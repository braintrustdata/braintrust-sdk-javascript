import { describe, test, expect, beforeAll, afterAll } from "vite-plus/test";
import { execSync } from "child_process";
import * as fs from "fs";
import * as path from "path";
import * as os from "os";
import * as ts from "typescript";
import * as tar from "tar";

/**
 * API Compatibility Test
 *
 * This test ensures that the public TypeScript API surface of the braintrust package
 * doesn't regress between versions, respecting semver rules:
 *
 * - Major version bumps: Breaking changes are allowed
 * - Minor version bumps: Only additions are allowed (no breaking changes)
 * - Patch version bumps: Only additions are allowed (no breaking changes)
 *
 * ## How It Works
 *
 * 1. Downloads the latest published version from npm
 * 2. Extracts the .d.ts files for each built entrypoint
 * 3. Parses both published and current .d.ts files using TypeScript Compiler API
 * 4. Compares exported symbols (functions, classes, interfaces, types, etc.)
 * 5. Fails if breaking changes are detected in non-major version bumps
 *
 * ## Running the Test
 *
 * ```bash
 * cd sdk/js
 * pnpm build  # Must build first to generate .d.ts files
 * pnpm test src/api-compatibility.test.ts
 * ```
 *
 * ## What Gets Checked
 *
 * For each entrypoint, the test compares:
 * - Removed exports (breaking change)
 * - Modified export signatures (breaking change)
 * - Added exports (non-breaking, logged for info)
 *
 * ## Technology
 *
 * Uses the TypeScript Compiler API (typescript package), a mature and well-tested
 * tool maintained by Microsoft. This approach is more reliable than custom parsing
 * and handles complex TypeScript syntax correctly.
 */

interface Entrypoint {
  name: string;
  typesPath: string;
  runtimePath: string;
}

/** Read paths from each package's own manifest, since layouts change between releases. */
function getEntrypointsFromPackageExports(packageRoot: string): Entrypoint[] {
  const pkg = JSON.parse(
    fs.readFileSync(path.join(packageRoot, "package.json"), "utf8"),
  );
  function target(
    value: unknown,
    condition: "types" | "runtime",
  ): string | undefined {
    if (typeof value === "string") return value;
    if (!value || typeof value !== "object") return undefined;
    const conditions = value as Record<string, unknown>;
    for (const key of condition === "types"
      ? ["types", "node", "import", "default"]
      : ["node", "import", "default"]) {
      if (conditions[key] !== undefined) {
        const resolved = target(conditions[key], condition);
        if (resolved) return resolved;
      }
    }
    return undefined;
  }
  return Object.entries(pkg.exports).flatMap(([name, entry]) => {
    const typesPath = target(entry, "types");
    const runtimePath = target(entry, "runtime");
    if (!typesPath || !/\.d\.[cm]?ts$/.test(typesPath) || !runtimePath)
      return [];
    return [
      { name: name === "." ? "main" : name.slice(2), typesPath, runtimePath },
    ];
  });
}

let ENTRYPOINTS: Entrypoint[] = [];

interface VersionInfo {
  major: number;
  minor: number;
  patch: number;
}

interface ExportedSymbol {
  name: string;
  kind: string;
  signature: string;
}

function parseVersion(version: string): VersionInfo {
  const match = version.match(/^(\d+)\.(\d+)\.(\d+)/);
  if (!match) {
    throw new Error(`Invalid version format: ${version}`);
  }
  return {
    major: parseInt(match[1], 10),
    minor: parseInt(match[2], 10),
    patch: parseInt(match[3], 10),
  };
}

function getVersionBumpType(
  published: VersionInfo,
  current: VersionInfo,
): "major" | "minor" | "patch" | "none" {
  if (current.major > published.major) return "major";
  if (current.minor > published.minor) return "minor";
  if (current.patch > published.patch) return "patch";
  return "none";
}

function getChangesetBumpType(
  packageName: string,
): "major" | "minor" | "patch" | null {
  const changesetDir = path.join(__dirname, "..", "..", "..", ".changeset");
  if (!fs.existsSync(changesetDir)) {
    return null;
  }

  const bumpPriority = { patch: 1, minor: 2, major: 3 } as const;
  let highestBump: "major" | "minor" | "patch" | null = null;
  const escapedPackageName = packageName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const packageBumpPattern = new RegExp(
    `^\\s*["']?${escapedPackageName}["']?\\s*:\\s*(major|minor|patch)\\s*$`,
    "m",
  );

  for (const file of fs.readdirSync(changesetDir)) {
    if (!file.endsWith(".md")) {
      continue;
    }

    const contents = fs.readFileSync(path.join(changesetDir, file), "utf8");
    const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---/.exec(contents)?.[1];
    const bump = frontmatter?.match(packageBumpPattern)?.[1] as
      | "major"
      | "minor"
      | "patch"
      | undefined;
    if (
      bump &&
      (!highestBump || bumpPriority[bump] > bumpPriority[highestBump])
    ) {
      highestBump = bump;
    }
  }

  return highestBump;
}

/**
 * Extracts exports and their signatures from a .d.ts file.
 * For bulk exports (export { A, B, C }), looks up the actual declaration
 * of each symbol to get its true signature, rather than using the export statement.
 */
function extractExportsFromDts(
  program: ts.Program,
  filePath: string,
): Map<string, ExportedSymbol> {
  const checker = program.getTypeChecker();
  const source = program.getSourceFile(filePath);
  if (!source) throw new Error(`Missing declarations: ${filePath}`);
  const module = checker.getSymbolAtLocation(source);
  if (!module) throw new Error(`No module exports in ${filePath}`);
  return new Map(
    checker.getExportsOfModule(module).map((exported) => {
      const symbol =
        exported.flags & ts.SymbolFlags.Alias
          ? checker.getAliasedSymbol(exported)
          : exported;
      const declarations = symbol.declarations ?? [];
      const declaration = declarations[0];
      return [
        exported.name,
        {
          name: exported.name,
          kind: declaration ? getNodeKind(declaration) : "re-export",
          signature: declarations
            .map((node) => getCompatibilitySignature(node, program))
            .join("\n"),
        },
      ];
    }),
  );
}

function getCompatibilitySignature(
  node: ts.Declaration,
  program: ts.Program,
): string {
  let signature = node.getText();
  if (!ts.isFunctionDeclaration(node)) return signature;

  const checker = program.getTypeChecker();
  // Work backwards so replacements preserve offsets for earlier parameters.
  for (const { type } of [...node.parameters].reverse()) {
    if (
      !type ||
      !ts.isTypeReferenceNode(type) ||
      type.typeName.getText() !== "Readonly"
    )
      continue;
    const declaration = checker.getSymbolAtLocation(type.typeName)
      ?.declarations?.[0];
    const inner = type.typeArguments?.[0];
    if (
      !inner ||
      !declaration ||
      !program.isSourceFileDefaultLibrary(declaration.getSourceFile())
    )
      continue;

    // Readonly is transparent for plain options, but can change the contract
    // for arrays, tuples, callable types, and classes with private members.
    const wrappedType = checker.getTypeFromTypeNode(type);
    const innerType = checker.getTypeFromTypeNode(inner);
    if (
      innerType.flags & ts.TypeFlags.Any ||
      !checker.isTypeAssignableTo(wrappedType, innerType) ||
      !checker.isTypeAssignableTo(innerType, wrappedType)
    )
      continue;
    signature =
      signature.slice(0, type.getStart() - node.getStart()) +
      inner.getText() +
      signature.slice(type.end - node.getStart());
  }
  return signature;
}

function getNodeKind(node: ts.Node): string {
  if (ts.isFunctionDeclaration(node)) return "function";
  if (ts.isClassDeclaration(node)) return "class";
  if (ts.isInterfaceDeclaration(node)) return "interface";
  if (ts.isTypeAliasDeclaration(node)) return "type";
  if (ts.isEnumDeclaration(node)) return "enum";
  if (ts.isVariableStatement(node) || ts.isVariableDeclaration(node))
    return "variable";
  if (ts.isModuleDeclaration(node)) return "namespace";
  return "unknown";
}

/**
 * Extracts actual runtime exports from a JavaScript module file
 */
function extractRuntimeExports(
  program: ts.Program,
  modulePath: string,
): Set<string> {
  const source = program.getSourceFile(modulePath);
  if (!source) throw new Error(`Missing runtime entrypoint: ${modulePath}`);
  const checker = program.getTypeChecker();
  const module = checker.getSymbolAtLocation(source);
  if (!module) throw new Error(`No runtime module in ${modulePath}`);
  return new Set(
    checker.getExportsOfModule(module).map((symbol) => symbol.name),
  );
}

/**
 * Verifies that runtime exports match TypeScript declarations
 * Only checks value exports (functions, classes, variables), not pure types
 */
function verifyRuntimeMatchesTypes(
  dtsExports: Map<string, ExportedSymbol>,
  runtimeExports: Set<string>,
  entrypointName: string,
): string[] {
  const errors: string[] = [];

  // Check that non-type exports in .d.ts actually exist at runtime
  for (const [name, symbol] of dtsExports) {
    // Skip pure types (they don't exist at runtime)
    if (
      symbol.kind === "type" ||
      symbol.kind === "interface" ||
      name === "default"
    ) {
      continue;
    }

    // This should be a runtime value - verify it exists
    if (!runtimeExports.has(name)) {
      errors.push(
        `${name} is declared in ${entrypointName}.d.ts as a ${symbol.kind} but is NOT exported in the runtime JavaScript`,
      );
    }
  }

  return errors;
}

function compareExports(
  publishedExports: Map<string, ExportedSymbol>,
  currentExports: Map<string, ExportedSymbol>,
  typesPath: string,
): {
  removed: ExportedSymbol[];
  added: ExportedSymbol[];
  modified: Array<{
    name: string;
    before: string;
    after: string;
    kind: string;
  }>;
} {
  const removed: ExportedSymbol[] = [];
  const added: ExportedSymbol[] = [];
  const modified: Array<{
    name: string;
    before: string;
    after: string;
    kind: string;
  }> = [];

  // Internal exports are outside the supported public API compatibility contract.
  const internalExports = new Set(["_exportsForTestingOnly"]);
  if (typesPath === "dist/instrumentation/index.d.ts") {
    // These plugin implementation details were historically exported for SDK use.
    internalExports.add("ChannelHandlers");
    internalExports.add("BasePlugin");
  }

  // Check for removed or modified exports
  for (const [name, publishedSymbol] of publishedExports) {
    // Skip internal exports - they can change without being breaking changes
    if (internalExports.has(name)) {
      continue;
    }

    const currentSymbol = currentExports.get(name);
    if (!currentSymbol) {
      removed.push(publishedSymbol);
    } else if (
      !areSignaturesCompatible(
        publishedSymbol.signature,
        currentSymbol.signature,
        publishedSymbol.kind,
      )
    ) {
      modified.push({
        name,
        before: publishedSymbol.signature,
        after: currentSymbol.signature,
        kind: publishedSymbol.kind,
      });
    }
  }

  // Check for added exports
  for (const [name, currentSymbol] of currentExports) {
    // Skip internal exports - their additions don't count as public API additions
    if (internalExports.has(name)) {
      continue;
    }

    if (!publishedExports.has(name)) {
      added.push(currentSymbol);
    }
  }

  return { removed, added, modified };
}

/**
 * Strips JSDoc comments from a signature.
 * JSDoc comments are documentation only and don't affect the API surface.
 */
function stripJSDocComments(sig: string): string {
  // Remove /** ... */ style comments (including multiline)
  return sig.replace(/\/\*\*[\s\S]*?\*\//g, "").trim();
}

function areSignaturesCompatible(
  oldSig: string,
  newSig: string,
  kind?: string,
): boolean {
  // Strip JSDoc comments first - they're documentation only
  const oldStripped = stripJSDocComments(oldSig);
  const newStripped = stripJSDocComments(newSig);

  // Normalize whitespace for comparison
  const normalize = (s: string) => s.replace(/\s+/g, " ").trim();

  const oldNorm = normalize(oldStripped);
  const newNorm = normalize(newStripped);

  // If they're exactly the same, they're compatible
  if (oldNorm === newNorm) {
    return true;
  }

  // Dispatch to type-specific compatibility checkers
  switch (kind) {
    case "interface":
      return areInterfaceSignaturesCompatible(oldNorm, newNorm);

    case "function":
      return areFunctionSignaturesCompatible(oldNorm, newNorm);

    case "type":
      return areTypeAliasSignaturesCompatible(oldNorm, newNorm);

    case "enum":
      return areEnumSignaturesCompatible(oldNorm, newNorm);

    case "class":
      return areClassSignaturesCompatible(oldNorm, newNorm);

    case "variable":
      // Special handling for Zod schemas
      if (oldNorm.includes("ZodObject") && newNorm.includes("ZodObject")) {
        return areZodSchemaSignaturesCompatible(oldNorm, newNorm);
      }
      // Special handling for const arrays (tuples) - adding values is compatible
      if (oldNorm.includes("readonly [") && newNorm.includes("readonly [")) {
        return areConstArraySignaturesCompatible(oldNorm, newNorm);
      }
      // For other variables, use conservative check (exact match)
      return oldNorm === newNorm;
  }

  // Strategy: Normalize both signatures by removing optional markers and default values,
  // then compare. If the normalized versions match, and the new signature only adds
  // optionality (either via ? or default values), it's backward compatible.

  // Step 1: Remove default values and normalize optional parameters
  // This regex removes default values like "= {}" or "= defaultValue"
  const removeDefaults = (s: string) =>
    s.replace(/=\s*\{[^}]*\}/g, "= {}").replace(/=\s*[^,)}]+/g, "");

  // Step 2: Create a "base" version of each signature by removing optionality
  // This allows us to compare the core structure
  const createBaseSignature = (s: string): string => {
    let base = s;
    // Remove default values first (they come after optional markers)
    base = removeDefaults(base);
    // Remove optional markers from parameters (param?: Type -> param: Type)
    // But preserve them in object types for now
    base = base.replace(/(\w+)\?:\s*/g, "$1: ");
    // Remove optional markers from object properties (field?: Type -> field: Type)
    // This is tricky - we need to handle nested objects, so we do a simple replacement
    // that works for most cases
    base = base.replace(/([a-zA-Z_$][a-zA-Z0-9_$]*)\?:\s*/g, "$1: ");
    return base;
  };

  const oldBase = createBaseSignature(oldNorm);
  const newBase = createBaseSignature(newNorm);

  // If base signatures match, check if only optionality was added
  if (oldBase === newBase) {
    // Base structures are identical - check if new signature only adds optionality
    // This means:
    // 1. Parameters that were required became optional (param: Type -> param?: Type or param?: Type = ...)
    // 2. Object properties gained optional markers (field: Type -> field?: Type)
    // 3. Default values were added

    // If old has a required param and new has it as optional, that's compatible
    // Pattern: old has "param: Type" and new has "param?: Type" or "param?: Type = ..."
    // We already normalized these in createBaseSignature, so if bases match,
    // the differences are only in optionality markers or defaults, which are compatible.
    return true;
  }

  // Step 3: Check for the specific pattern where a required parameter becomes optional
  // Pattern: old has "param: Type" and new has "param?: Type" or "param?: Type = defaultValue"
  // This requires matching parameter names, which is complex with nested types.

  // Step 4: Handle the case where object types gain optional fields
  // When object types gain optional fields, the base signatures won't match exactly
  // because new fields are added. We need a different strategy.

  // Extract the core signature parts (name, params region, return type)
  const extractCoreParts = (s: string) => {
    // Match: name(parameters): returnType
    const match = s.match(/^(\w+)\s*\(([^)]*)\)\s*:\s*(.+)$/);
    if (match) {
      return {
        name: match[1],
        params: match[2],
        returnType: match[3],
      };
    }
    // For class methods, pattern might be slightly different
    // Try: public method(parameters): returnType
    const methodMatch = s.match(
      /(?:public\s+)?(\w+)\s*\(([^)]*)\)\s*:\s*(.+)$/,
    );
    if (methodMatch) {
      return {
        name: methodMatch[1],
        params: methodMatch[2],
        returnType: methodMatch[3],
      };
    }
    return null;
  };

  const oldParts = extractCoreParts(oldNorm);
  const newParts = extractCoreParts(newNorm);

  if (oldParts && newParts) {
    // Check if name and return type match
    if (
      oldParts.name === newParts.name &&
      oldParts.returnType === newParts.returnType
    ) {
      // Parameters changed, but name and return type match
      // This is a strong signal that changes are likely backward-compatible
      // (e.g., adding optional parameters or optional fields to object types)

      // Count parameters (simple comma count at top level)
      const countParams = (params: string): number => {
        if (!params.trim()) return 0;
        // Count commas at the top level (not inside brackets/braces/parens)
        let depth = 0;
        let count = 0;
        for (let i = 0; i < params.length; i++) {
          const char = params[i];
          if (char === "<" || char === "{" || char === "(") {
            depth++;
          } else if (char === ">" || char === "}" || char === ")") {
            depth--;
          } else if (char === "," && depth === 0) {
            count++;
          }
        }
        return count + 1; // +1 because N commas means N+1 params
      };

      const oldParamCount = countParams(oldParts.params);
      const newParamCount = countParams(newParts.params);

      // If parameter counts are the same or new has at most one more parameter,
      // consider it compatible. This covers:
      // 1. Required param -> optional param (same count)
      // 2. Adding optional parameter at end (+1 count)
      // 3. Object types gaining optional fields (same count, different content)
      if (
        newParamCount >= oldParamCount &&
        newParamCount <= oldParamCount + 1
      ) {
        return true;
      }
    }
  }

  // If we can't determine compatibility, be conservative
  return false;
}

/**
 * Compares function signatures to determine if changes are backwards compatible.
 * Adding optional parameters at the end or making parameters optional is compatible.
 */
function areFunctionSignaturesCompatible(
  oldFn: string,
  newFn: string,
): boolean {
  // Extract function name and parameters. The parameter list is extracted by
  // balancing parentheses (rather than a `[^)]*` regex) so that parameters whose
  // types contain their own parentheses -- e.g. a `callback: () => R` arrow type
  // -- are captured in full instead of truncating the signature.
  const parseFunctionSig = (sig: string) => {
    const headerMatch = sig.match(
      /(?:export\s+)?(?:declare\s+)?function\s+(\w+)\s*(?:<[^(]*>)?\s*\(/,
    );
    if (!headerMatch || headerMatch.index === undefined) return null;
    const name = headerMatch[1];

    const openParenIndex = headerMatch.index + headerMatch[0].length - 1;
    let depth = 0;
    let closeParenIndex = -1;
    for (let i = openParenIndex; i < sig.length; i++) {
      const char = sig[i];
      if (char === "(") {
        depth++;
      } else if (char === ")") {
        depth--;
        if (depth === 0) {
          closeParenIndex = i;
          break;
        }
      }
    }
    if (closeParenIndex === -1) return null;

    const params = sig.slice(openParenIndex + 1, closeParenIndex).trim();
    const afterParams = sig.slice(closeParenIndex + 1).trim();
    if (!afterParams.startsWith(":")) return null;
    const returnType = afterParams.slice(1).trim();

    return {
      name,
      params,
      returnType,
    };
  };

  const oldParsed = parseFunctionSig(oldFn);
  const newParsed = parseFunctionSig(newFn);

  if (!oldParsed || !newParsed || oldParsed.name !== newParsed.name) {
    return false; // Can't parse or different function names
  }

  // Return type must match (simple check)
  if (oldParsed.returnType !== newParsed.returnType) {
    return false;
  }

  // Parse parameters
  const parseParams = (paramStr: string) => {
    if (!paramStr.trim()) return [];

    const params: Array<{ name: string; type: string; optional: boolean }> = [];
    let depth = 0;
    let current = "";

    for (let i = 0; i < paramStr.length; i++) {
      const char = paramStr[i];

      if (char === "<" || char === "{" || char === "(") {
        depth++;
        current += char;
      } else if (char === ">" || char === "}" || char === ")") {
        depth--;
        current += char;
      } else if (char === "," && depth === 0) {
        if (current.trim()) {
          params.push(parseParam(current.trim()));
        }
        current = "";
      } else {
        current += char;
      }
    }

    if (current.trim()) {
      params.push(parseParam(current.trim()));
    }

    return params;
  };

  const parseParam = (paramStr: string) => {
    // Match: name?: Type or name: Type or name: Type = default
    let optional = false;
    let name = "";
    let type = "";

    // Check for default value (makes it optional)
    const hasDefault = paramStr.includes("=");
    if (hasDefault) {
      paramStr = paramStr.substring(0, paramStr.indexOf("=")).trim();
      optional = true;
    }

    // Check for optional marker
    const colonIndex = paramStr.indexOf(":");
    if (colonIndex > 0) {
      const namePart = paramStr.substring(0, colonIndex).trim();
      if (namePart.endsWith("?")) {
        optional = true;
        name = namePart.substring(0, namePart.length - 1).trim();
      } else {
        name = namePart;
      }
      type = paramStr.substring(colonIndex + 1).trim();
    }

    return { name, type, optional };
  };

  const oldParams = parseParams(oldParsed.params);
  const newParams = parseParams(newParsed.params);

  // Check if all old required params exist in same positions with same types
  for (let i = 0; i < oldParams.length; i++) {
    const oldParam = oldParams[i];
    const newParam = newParams[i];

    if (!newParam) {
      // Parameter was removed - breaking change
      return false;
    }

    if (
      oldParam.type !== newParam.type &&
      !areParamTypesCompatible(oldParam.type, newParam.type)
    ) {
      // Parameter type changed incompatibly - breaking change
      return false;
    }

    // If old param was required, new param can be required or optional (compatible)
    // If old param was optional, new param must be optional (making it required is breaking)
    if (oldParam.optional && !newParam.optional) {
      return false;
    }
  }

  // Check new parameters beyond old params
  for (let i = oldParams.length; i < newParams.length; i++) {
    const newParam = newParams[i];
    // New parameters must be optional or have defaults
    if (!newParam.optional) {
      return false;
    }
  }

  return true;
}

/**
 * Normalizes type references to handle equivalent forms:
 * - z.infer<typeof Type> -> TypeType
 * - z.infer<typeof Type$N> -> TypeType (handles TypeScript disambiguation suffixes)
 * - Type$1, Type$2, etc. -> Type (removes TypeScript disambiguation suffixes)
 */
function normalizeTypeReference(type: string): string {
  // First normalize z.infer<typeof TypeName$N> patterns - handle both with and without $N suffix
  // This handles: z.infer<typeof ObjectReference$1> -> ObjectReferenceType
  // And: z.infer<typeof ObjectReference> -> ObjectReferenceType
  // Match the full identifier (which may include $ suffix) and extract just the base name
  type = type.replace(
    /z\.infer<typeof\s+([\w$]+)>/g,
    (match, fullIdentifier) => {
      // Extract base name by removing $ suffix if present
      // Simply remove any $ followed by digits from the end
      const baseName = fullIdentifier.replace(/\$\d+$/, "");
      return `${baseName}Type`;
    },
  );

  // Then remove any remaining TypeScript disambiguation suffixes
  // This handles cases like: ObjectReferenceType$1 -> ObjectReferenceType
  type = type.replace(/(\w+)\$\d+/g, "$1");

  return type;
}

function isObjectLiteralType(def: string): boolean {
  const trimmed = def.trim();
  return trimmed.startsWith("{") && trimmed.endsWith("}");
}

// True if the type text contains an inline object literal (e.g. an options
// object, possibly inside an intersection like `A & B & { ... }`).
function containsObjectLiteralType(def: string): boolean {
  return def.includes("{") && def.includes("}");
}

/**
 * True if a parameter type changed from `oldType` to `newType` in a
 * backwards-compatible way: identical, widened to a union that still accepts the
 * old type (`T` -> `T | U`), or an object-literal/options type whose fields were
 * only added (optional) or widened (e.g. an inline `{ parent?: string }` ->
 * `{ parent?: string | Context }`, including inside an intersection).
 */
function areParamTypesCompatible(oldType: string, newType: string): boolean {
  const oldNorm = normalizeTypeReference(oldType.replace(/\s+/g, " ").trim());
  const newNorm = normalizeTypeReference(newType.replace(/\s+/g, " ").trim());
  if (oldNorm === newNorm) {
    return true;
  }
  if (isUnionTypeWidening(oldNorm, newNorm)) {
    return true;
  }
  if (
    containsObjectLiteralType(oldType) &&
    containsObjectLiteralType(newType) &&
    areObjectTypeDefinitionsCompatible(oldType, newType)
  ) {
    return true;
  }
  return false;
}

function parseObjectTypeProps(
  def: string,
): Map<string, { type: string; optional: boolean }> {
  const props = new Map<string, { type: string; optional: boolean }>();

  let braceDepth = 0;
  let startIdx = -1;
  for (let i = 0; i < def.length; i++) {
    if (def[i] === "{") {
      if (braceDepth === 0) startIdx = i + 1;
      braceDepth++;
    } else if (def[i] === "}") {
      braceDepth--;
      if (braceDepth === 0 && startIdx !== -1) {
        const body = def.substring(startIdx, i);

        let depth = 0;
        let current = "";
        let propName = "";
        let isOptional = false;
        let inPropName = true;

        for (let j = 0; j < body.length; j++) {
          const char = body[j];

          if (char === "<" || char === "{" || char === "(") {
            depth++;
            if (!inPropName) current += char;
          } else if (char === ">" || char === "}" || char === ")") {
            depth--;
            if (!inPropName) current += char;
          } else if (char === "?" && depth === 0 && inPropName) {
            isOptional = true;
          } else if (char === ":" && depth === 0 && inPropName) {
            inPropName = false;
            propName = current.trim();
            current = "";
          } else if (char === ";" && depth === 0) {
            if (propName) {
              props.set(propName, {
                type: current.trim(),
                optional: isOptional,
              });
            }
            current = "";
            propName = "";
            isOptional = false;
            inPropName = true;
          } else {
            if (inPropName) {
              if (char.trim()) current += char;
            } else {
              current += char;
            }
          }
        }

        if (propName && current.trim()) {
          props.set(propName, {
            type: current.trim(),
            optional: isOptional,
          });
        }

        break;
      }
    }
  }

  return props;
}

function areObjectTypeDefinitionsCompatible(
  oldDef: string,
  newDef: string,
): boolean {
  const oldProps = parseObjectTypeProps(oldDef);
  const newProps = parseObjectTypeProps(newDef);

  for (const [propName, oldProp] of oldProps) {
    const newProp = newProps.get(propName);

    if (!newProp) {
      return false;
    }

    const normalizeType = (type: string) =>
      normalizeTypeReference(type.replace(/\s+/g, " ").trim());
    const oldTypeNorm = normalizeType(oldProp.type);
    const newTypeNorm = normalizeType(newProp.type);

    if (oldTypeNorm !== newTypeNorm) {
      if (isUnionTypeWidening(oldTypeNorm, newTypeNorm)) {
        // accepted
      } else if (
        isObjectLiteralType(oldProp.type) &&
        isObjectLiteralType(newProp.type) &&
        areObjectTypeDefinitionsCompatible(oldProp.type, newProp.type)
      ) {
        // accepted: nested object literal is structurally compatible
      } else {
        return false;
      }
    }

    if (oldProp.optional && !newProp.optional) {
      return false;
    }
  }

  for (const [propName, newProp] of newProps) {
    if (!oldProps.has(propName) && !newProp.optional) {
      return false;
    }
  }

  return true;
}

function parseTypeAliasDefinitionNode(def: string): ts.TypeNode | null {
  const sourceFile = ts.createSourceFile(
    "type-alias.ts",
    `type __ApiCompatAlias = ${def};`,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );

  let declaration: ts.TypeAliasDeclaration | undefined;
  ts.forEachChild(sourceFile, (node) => {
    if (ts.isTypeAliasDeclaration(node) && !declaration) {
      declaration = node;
    }
  });

  return declaration?.type ?? null;
}

function getIntersectionParts(def: string): string[] {
  const typeNode = parseTypeAliasDefinitionNode(def);
  if (!typeNode) {
    return [def.trim()];
  }

  if (ts.isIntersectionTypeNode(typeNode)) {
    return typeNode.types.map((type) => type.getText());
  }

  return [typeNode.getText()];
}

function getTypeLiteralPart(def: string): string | null {
  const typeNode = parseTypeAliasDefinitionNode(def);
  if (!typeNode) {
    return null;
  }

  if (ts.isTypeLiteralNode(typeNode)) {
    return typeNode.getText();
  }

  if (ts.isIntersectionTypeNode(typeNode)) {
    const literalPart = typeNode.types.find((type) =>
      ts.isTypeLiteralNode(type),
    );
    return literalPart?.getText() ?? null;
  }

  return null;
}

function areTypeAliasSignaturesCompatible(
  oldType: string,
  newType: string,
): boolean {
  // Extract type name and definition
  const parseTypeSig = (sig: string) => {
    // Match: export type Name = Definition or export type Name<T> = Definition
    // Also handles non-exported aliases for re-exports.
    const match = sig.match(
      /(?:export\s+)?type\s+(\w+)(?:<[^>]+>)?\s*=\s*(.+)$/s,
    );
    if (!match) return null;

    return {
      name: match[1],
      definition: match[2].trim(),
    };
  };

  const oldParsed = parseTypeSig(oldType);
  const newParsed = parseTypeSig(newType);

  if (!oldParsed || !newParsed || oldParsed.name !== newParsed.name) {
    return false; // Can't parse or different type names
  }

  const oldDef = oldParsed.definition;
  const newDef = newParsed.definition;

  // Check if it's a union type (at top level, not inside braces/brackets/parens)
  const isUnion = (def: string) => {
    let depth = 0;
    for (let i = 0; i < def.length; i++) {
      const char = def[i];
      if (char === "<" || char === "{" || char === "(") {
        depth++;
      } else if (char === ">" || char === "}" || char === ")") {
        depth--;
      } else if (char === "|" && depth === 0) {
        return true; // Found a pipe at top level
      }
    }
    return false;
  };

  if (isUnion(oldDef) || isUnion(newDef)) {
    // Parse union members
    const parseUnion = (def: string): Set<string> => {
      const members = new Set<string>();
      let depth = 0;
      let current = "";

      for (let i = 0; i < def.length; i++) {
        const char = def[i];

        if (char === "<" || char === "{" || char === "(") {
          depth++;
          current += char;
        } else if (char === ">" || char === "}" || char === ")") {
          depth--;
          current += char;
        } else if (char === "|" && depth === 0) {
          if (current.trim()) {
            members.add(current.trim());
          }
          current = "";
        } else {
          current += char;
        }
      }

      if (current.trim()) {
        members.add(current.trim());
      }

      return members;
    };

    const oldMembers = parseUnion(oldDef);
    const newMembers = parseUnion(newDef);

    // Check if all old members exist in new (union widening is compatible)
    for (const oldMember of oldMembers) {
      if (!newMembers.has(oldMember)) {
        // Union narrowed - breaking change
        return false;
      }
    }

    return true;
  }

  if (isObjectLiteralType(oldDef) && isObjectLiteralType(newDef)) {
    return areObjectTypeDefinitionsCompatible(oldDef, newDef);
  }

  const oldTypeLiteralPart = getTypeLiteralPart(oldDef);
  const newTypeLiteralPart = getTypeLiteralPart(newDef);

  if (oldTypeLiteralPart && newTypeLiteralPart) {
    return areObjectTypeDefinitionsCompatible(
      oldTypeLiteralPart,
      newTypeLiteralPart,
    );
  }

  const oldIntersectionParts = getIntersectionParts(oldDef);
  const newIntersectionParts = getIntersectionParts(newDef);

  if (oldIntersectionParts.length > 1 || newIntersectionParts.length > 1) {
    if (oldIntersectionParts.length !== newIntersectionParts.length) {
      return false;
    }

    const usedNewIndices = new Set<number>();

    for (const oldPart of oldIntersectionParts) {
      const oldPartNorm = normalizeTypeReference(
        oldPart.replace(/\s+/g, " ").trim(),
      );

      let matched = false;
      for (const [index, newPart] of newIntersectionParts.entries()) {
        if (usedNewIndices.has(index)) {
          continue;
        }

        const newPartNorm = normalizeTypeReference(
          newPart.replace(/\s+/g, " ").trim(),
        );

        if (oldPartNorm === newPartNorm) {
          usedNewIndices.add(index);
          matched = true;
          break;
        }

        if (
          isObjectLiteralType(oldPart) &&
          isObjectLiteralType(newPart) &&
          areObjectTypeDefinitionsCompatible(oldPart, newPart)
        ) {
          usedNewIndices.add(index);
          matched = true;
          break;
        }
      }

      if (!matched) {
        return false;
      }
    }

    return true;
  }

  // For other types, normalize and compare
  // This handles cases where TypeScript generates different names that are semantically equivalent
  const oldDefNorm = normalizeTypeReference(oldDef);
  const newDefNorm = normalizeTypeReference(newDef);
  return oldDefNorm === newDefNorm;
}

/**
 * Compares enum signatures to determine if changes are backwards compatible.
 * Adding new enum values is compatible, but removing or changing values is not.
 */
function areEnumSignaturesCompatible(
  oldEnum: string,
  newEnum: string,
): boolean {
  // Extract enum name and members
  const parseEnumSig = (sig: string) => {
    // Match: export enum Name { members } OR declare enum Name { members } OR enum Name { members } (for re-exports)
    const match = sig.match(
      /(?:export\s+)?(?:declare\s+)?enum\s+(\w+)\s*\{([^}]*)\}/,
    );
    if (!match) return null;

    const name = match[1];
    const body = match[2];

    // Parse enum members
    const members = new Map<string, string>();
    let depth = 0;
    let current = "";

    for (let i = 0; i < body.length; i++) {
      const char = body[i];

      if (char === "<" || char === "{" || char === "(") {
        depth++;
        current += char;
      } else if (char === ">" || char === "}" || char === ")") {
        depth--;
        current += char;
      } else if (char === "," && depth === 0) {
        if (current.trim()) {
          const [memberName, memberValue] = parseMember(current.trim());
          members.set(memberName, memberValue);
        }
        current = "";
      } else {
        current += char;
      }
    }

    if (current.trim()) {
      const [memberName, memberValue] = parseMember(current.trim());
      members.set(memberName, memberValue);
    }

    return { name, members };
  };

  const parseMember = (memberStr: string): [string, string] => {
    const eqIndex = memberStr.indexOf("=");
    if (eqIndex > 0) {
      const name = memberStr.substring(0, eqIndex).trim();
      const value = memberStr.substring(eqIndex + 1).trim();
      return [name, value];
    }
    return [memberStr.trim(), ""];
  };

  const oldParsed = parseEnumSig(oldEnum);
  const newParsed = parseEnumSig(newEnum);

  if (!oldParsed || !newParsed || oldParsed.name !== newParsed.name) {
    return false; // Can't parse or different enum names
  }

  // Check all old members exist in new with same values
  for (const [memberName, memberValue] of oldParsed.members) {
    const newValue = newParsed.members.get(memberName);

    if (newValue === undefined) {
      // Member removed - breaking change
      return false;
    }

    if (memberValue !== newValue) {
      // Member value changed - breaking change
      return false;
    }
  }

  // New members are allowed
  return true;
}

/**
 * Checks if a type change represents union widening (backwards compatible).
 * Returns true if oldType is a subset of newType (e.g., T -> T | U | V).
 */
function isUnionTypeWidening(oldType: string, newType: string): boolean {
  // Check if newType is a union that includes oldType
  const isUnion = (type: string) => type.includes("|");

  if (!isUnion(newType)) {
    // New type is not a union, so it's not widening
    return false;
  }

  // Parse union members from newType
  const parseUnionMembers = (type: string): Set<string> => {
    const members = new Set<string>();
    let depth = 0;
    let current = "";

    for (let i = 0; i < type.length; i++) {
      const char = type[i];

      if (char === "<" || char === "{" || char === "(") {
        depth++;
        current += char;
      } else if (char === ">" || char === "}" || char === ")") {
        depth--;
        current += char;
      } else if (char === "|" && depth === 0) {
        if (current.trim()) {
          members.add(current.trim());
        }
        current = "";
      } else {
        current += char;
      }
    }

    if (current.trim()) {
      members.add(current.trim());
    }

    return members;
  };

  const newMembers = parseUnionMembers(newType);

  // Check if oldType (or oldType as a union) is a subset of newType
  if (isUnion(oldType)) {
    const oldMembers = parseUnionMembers(oldType);
    // All old members must be in new members
    for (const oldMember of oldMembers) {
      if (!newMembers.has(oldMember)) {
        return false;
      }
    }
    return true;
  } else {
    // oldType is a single type - check if it's in the new union
    return newMembers.has(oldType);
  }
}

/**
 * Compares interface signatures to determine if changes are backwards compatible.
 * Adding optional fields to interfaces is backwards compatible.
 */
function areInterfaceSignaturesCompatible(
  oldInterface: string,
  newInterface: string,
): boolean {
  type InterfaceMethod = {
    params: Array<{ type: string; optional: boolean }>;
    returnType: string;
    optional: boolean;
  };

  const parseInterface = (interfaceSig: string) => {
    const sourceFile = ts.createSourceFile(
      "interface.ts",
      interfaceSig,
      ts.ScriptTarget.Latest,
      true,
      ts.ScriptKind.TS,
    );

    let declaration: ts.InterfaceDeclaration | undefined;
    ts.forEachChild(sourceFile, (node) => {
      if (ts.isInterfaceDeclaration(node) && !declaration) {
        declaration = node;
      }
    });

    if (!declaration) {
      return null;
    }

    const fields = new Map<string, { type: string; optional: boolean }>();
    const methods = new Map<string, InterfaceMethod>();
    for (const member of declaration.members) {
      if (ts.isPropertySignature(member) && member.type) {
        fields.set(member.name.getText(sourceFile), {
          type: member.type.getText(sourceFile),
          optional: !!member.questionToken,
        });
      } else if (ts.isMethodSignature(member)) {
        // Method members (e.g. `inject(carrier?): ...`) are captured so that
        // adding a method, or widening a method's parameters, can be recognized
        // as backwards compatible rather than treated as unparseable.
        methods.set(member.name.getText(sourceFile), {
          params: member.parameters.map((param) => ({
            type: param.type ? param.type.getText(sourceFile) : "any",
            optional: !!param.questionToken || !!param.initializer,
          })),
          returnType: member.type ? member.type.getText(sourceFile) : "any",
          optional: !!member.questionToken,
        });
      } else {
        // Unknown member kind (e.g. index/call signatures) - be conservative.
        return null;
      }
    }

    return {
      name: declaration.name.text,
      fields,
      methods,
    };
  };

  const oldParsed = parseInterface(oldInterface);
  const newParsed = parseInterface(newInterface);

  if (!oldParsed || !newParsed || oldParsed.name !== newParsed.name) {
    return false;
  }

  const oldFields = oldParsed.fields;
  const newFields = newParsed.fields;
  const oldMethods = oldParsed.methods;
  const newMethods = newParsed.methods;

  // Check that all old fields exist in new interface with compatible types
  for (const [fieldName, oldField] of oldFields) {
    const newField = newFields.get(fieldName);

    if (!newField) {
      // Field was removed - breaking change
      return false;
    }

    // Normalize field types for comparison (remove whitespace differences and normalize type references)
    const normalizeType = (type: string) =>
      normalizeTypeReference(type.replace(/\s+/g, " ").trim());
    const oldTypeNorm = normalizeType(oldField.type);
    const newTypeNorm = normalizeType(newField.type);

    if (oldTypeNorm !== newTypeNorm) {
      if (isUnionTypeWidening(oldTypeNorm, newTypeNorm)) {
        // accepted: union type widened (e.g. `T` → `T | U`)
      } else if (
        isObjectLiteralType(oldField.type) &&
        isObjectLiteralType(newField.type) &&
        areObjectTypeDefinitionsCompatible(oldField.type, newField.type)
      ) {
        // accepted: inline object literal field is structurally compatible
        // (e.g. an optional property added to `integrations`)
      } else {
        // Field type changed in an incompatible way - breaking change
        return false;
      }
    }

    // Check if required field became optional - that's compatible
    // Check if optional field became required - that's breaking
    if (!oldField.optional && newField.optional) {
      // Required -> Optional: compatible
      continue;
    } else if (oldField.optional && !newField.optional) {
      // Optional -> Required: breaking
      return false;
    }
  }

  // New fields are allowed if they're optional
  for (const [fieldName, newField] of newFields) {
    if (!oldFields.has(fieldName)) {
      // New field - must be optional
      if (!newField.optional) {
        // New required field - breaking change
        return false;
      }
      // New optional field - compatible
    }
  }

  // Existing methods must still exist with a compatible signature.
  const normalizeType = (type: string) =>
    normalizeTypeReference(type.replace(/\s+/g, " ").trim());
  for (const [methodName, oldMethod] of oldMethods) {
    const newMethod = newMethods.get(methodName);
    if (!newMethod) {
      // Method removed - breaking change
      return false;
    }

    if (
      normalizeType(oldMethod.returnType) !==
      normalizeType(newMethod.returnType)
    ) {
      // Return type changed - breaking change
      return false;
    }

    // Each previously-existing parameter must remain, with a compatible type
    // (identical or widened to a union that still accepts the old type) and may
    // not become required if it was optional.
    for (let i = 0; i < oldMethod.params.length; i++) {
      const oldParam = oldMethod.params[i];
      const newParam = newMethod.params[i];
      if (!newParam) {
        return false;
      }
      if (
        oldParam.type !== newParam.type &&
        !areParamTypesCompatible(oldParam.type, newParam.type)
      ) {
        return false;
      }
      if (oldParam.optional && !newParam.optional) {
        return false;
      }
    }

    // Any added parameters must be optional.
    for (let i = oldMethod.params.length; i < newMethod.params.length; i++) {
      if (!newMethod.params[i].optional) {
        return false;
      }
    }
  }

  // Newly-added methods are additive (existing callers are unaffected), matching
  // how new optional fields are treated above.

  // All checks passed - interfaces are compatible
  return true;
}

/**
 * Compares const array (tuple) signatures to determine if changes are backwards compatible.
 * Adding new values at the end of a const array is backwards compatible.
 * Example: readonly ["a", "b"] -> readonly ["a", "b", "c"] is compatible
 */
function areConstArraySignaturesCompatible(
  oldSig: string,
  newSig: string,
): boolean {
  // Extract tuple members from signatures like:
  // declare const foo: readonly ["a", "b", "c"];
  // or: export const foo: readonly ["a", "b", "c"];
  const parseTupleMembers = (sig: string): string[] | null => {
    // Match: readonly ["value1", "value2", ...] or readonly [value1, value2, ...]
    const match = sig.match(/readonly\s*\[([^\]]*)\]/);
    if (!match) return null;

    const body = match[1];
    const members: string[] = [];
    let depth = 0;
    let current = "";

    for (let i = 0; i < body.length; i++) {
      const char = body[i];

      if (char === "<" || char === "{" || char === "(" || char === "[") {
        depth++;
        current += char;
      } else if (char === ">" || char === "}" || char === ")" || char === "]") {
        depth--;
        current += char;
      } else if (char === "," && depth === 0) {
        if (current.trim()) {
          members.push(current.trim());
        }
        current = "";
      } else {
        current += char;
      }
    }

    if (current.trim()) {
      members.push(current.trim());
    }

    return members;
  };

  const oldMembers = parseTupleMembers(oldSig);
  const newMembers = parseTupleMembers(newSig);

  if (!oldMembers || !newMembers) {
    return false; // Can't parse as tuple
  }

  // Check that all old members exist in the same position in new
  for (let i = 0; i < oldMembers.length; i++) {
    if (newMembers[i] !== oldMembers[i]) {
      // Member changed or removed - breaking change
      return false;
    }
  }

  // New members at the end are allowed (widening the tuple type)
  return true;
}

/**
 * Compares Zod schema signatures to determine if changes are backwards compatible.
 * Adding optional fields (z.ZodOptional) to object schemas is backwards compatible.
 */
function areZodSchemaSignaturesCompatible(
  oldSchema: string,
  newSchema: string,
): boolean {
  // Extract the fields from ZodObject definitions
  // Pattern: { field1: z.ZodType, field2: z.ZodOptional<z.ZodType>, ... }

  // Remove all ZodOptional wrappers to get base structure
  const removeOptionalWrappers = (s: string): string => {
    // Replace z.ZodOptional<Type> with Type
    return s.replace(/z\.ZodOptional<([^>]+)>/g, "$1");
  };

  const oldBase = removeOptionalWrappers(oldSchema);
  const newBase = removeOptionalWrappers(newSchema);

  // If removing optional wrappers makes them similar, the change is just adding optionality
  if (oldBase === newBase) {
    return true;
  }

  // Check if the only difference is new optional fields being added
  // Extract field names from object types
  const extractFieldNames = (s: string): Set<string> => {
    const fields = new Set<string>();
    // Match: fieldName: z.Zod...
    const matches = s.matchAll(/(\w+):\s*z\.Zod/g);
    for (const match of matches) {
      fields.add(match[1]);
    }
    return fields;
  };

  const oldFields = extractFieldNames(oldSchema);
  const newFields = extractFieldNames(newSchema);

  // Check if all old fields are present in new schema
  for (const field of oldFields) {
    if (!newFields.has(field)) {
      // A field was removed - breaking change
      return false;
    }
  }

  // All old fields are present, and potentially new optional fields were added
  // This is backwards compatible
  return true;
}

/**
 * Compares class signatures using a cheap heuristic first and a parsed
 * TypeScript AST fallback when the heuristic rejects the change.
 */
function areClassSignaturesCompatible(
  oldClass: string,
  newClass: string,
): boolean {
  // Extract class name to ensure we're comparing the same class
  const oldClassNameMatch = oldClass.match(/class\s+(\w+)/);
  const newClassNameMatch = newClass.match(/class\s+(\w+)/);

  if (
    !oldClassNameMatch ||
    !newClassNameMatch ||
    oldClassNameMatch[1] !== newClassNameMatch[1]
  ) {
    return false; // Different classes
  }

  // For classes, use a lenient heuristic: if class names match and the structure
  // is similar (similar length, same general structure), allow parameter-level changes.
  // This is more reliable than trying to parse all methods with regex.

  // Simple length-based check: if new class is similar length or slightly longer,
  // it's likely just adding optional fields/parameters (backward-compatible)
  const oldLength = oldClass.length;
  const newLength = newClass.length;
  const lengthRatio = newLength / Math.max(oldLength, 1);

  // If new is similar length (95-150% of old), allow it
  // Adding optional fields will increase length but not dramatically
  if (lengthRatio >= 0.95 && lengthRatio <= 1.5) {
    // Additional check: ensure new class contains the class name and key structural elements
    // This prevents completely unrelated classes from being considered compatible
    if (newClass.includes(oldClassNameMatch[1])) {
      return true;
    }
  }

  // Also check normalized versions (removing optional markers and defaults)
  // If normalized versions are similar, the changes are likely just optionality
  const oldNormalized = normalizeClassForFastPath(oldClass);
  const newNormalized = normalizeClassForFastPath(newClass);

  // Check if normalized versions are similar (one contains significant portion of the other)
  const similarityThreshold = Math.min(500, oldNormalized.length * 0.5);
  if (newNormalized.includes(oldNormalized.substring(0, similarityThreshold))) {
    return true;
  }

  const oldParsed = parseClassSignature(oldClass);
  const newParsed = parseClassSignature(newClass);
  if (!oldParsed || !newParsed) {
    return false;
  }

  return areParsedClassSignaturesCompatible(oldParsed, newParsed);
}

interface ParsedClassSignature {
  readonly name: string;
  readonly typeParameters: string;
  readonly heritage: string;
  readonly isAbstract: boolean;
  readonly members: Map<string, ParsedClassMember[]>;
}

interface ParsedClassParameter {
  readonly type: string;
  readonly optional: boolean;
  readonly rest: boolean;
}

interface ParsedClassCallableMember {
  readonly kind: "callable";
  readonly key: string;
  readonly typeParameters: string;
  readonly params: ParsedClassParameter[];
  readonly returnType: string;
}

interface ParsedClassPropertyMember {
  readonly kind: "property";
  readonly key: string;
  readonly type: string;
  readonly optional: boolean;
  readonly isReadonly: boolean;
}

type ParsedClassMember = ParsedClassCallableMember | ParsedClassPropertyMember;

function normalizeClassForFastPath(classText: string): string {
  let normalized = classText;
  normalized = normalized.replace(/([a-zA-Z_$][a-zA-Z0-9_$]*)\?:\s*/g, "$1: ");
  normalized = normalized.replace(/=\s*\{[^}]*\}/g, "= {}");
  normalized = normalized.replace(/=\s*[^,)}]+/g, "");
  return normalized;
}

function normalizeClassFragment(fragment: string): string {
  return normalizeTypeReference(fragment.replace(/\s+/g, " ").trim());
}

function hasModifier(node: ts.Node, kind: ts.SyntaxKind): boolean {
  if (!ts.canHaveModifiers(node)) {
    return false;
  }

  return !!ts.getModifiers(node)?.some((modifier) => modifier.kind === kind);
}

function getClassMemberVisibility(
  node: ts.Node,
): "public" | "protected" | "private" {
  if (hasModifier(node, ts.SyntaxKind.PrivateKeyword)) {
    return "private";
  }

  if (hasModifier(node, ts.SyntaxKind.ProtectedKeyword)) {
    return "protected";
  }

  return "public";
}

function isPrivateClassMember(member: ts.ClassElement): boolean {
  if (ts.isConstructorDeclaration(member)) {
    return false;
  }

  if (
    (ts.isPropertyDeclaration(member) ||
      ts.isMethodDeclaration(member) ||
      ts.isGetAccessorDeclaration(member) ||
      ts.isSetAccessorDeclaration(member)) &&
    member.name &&
    ts.isPrivateIdentifier(member.name)
  ) {
    return true;
  }

  return getClassMemberVisibility(member) === "private";
}

function isParameterProperty(parameter: ts.ParameterDeclaration): boolean {
  if (!ts.canHaveModifiers(parameter)) {
    return false;
  }

  return !!ts.getModifiers(parameter)?.some((modifier) => {
    return (
      modifier.kind === ts.SyntaxKind.PublicKeyword ||
      modifier.kind === ts.SyntaxKind.ProtectedKeyword ||
      modifier.kind === ts.SyntaxKind.PrivateKeyword ||
      modifier.kind === ts.SyntaxKind.ReadonlyKeyword
    );
  });
}

function addParsedClassMember(
  members: Map<string, ParsedClassMember[]>,
  member: ParsedClassMember,
): void {
  const existing = members.get(member.key);
  if (existing) {
    existing.push(member);
    return;
  }

  members.set(member.key, [member]);
}

function parseClassParameters(
  parameters: readonly ts.ParameterDeclaration[],
  sourceFile: ts.SourceFile,
): ParsedClassParameter[] {
  return parameters.map((parameter) => ({
    type: normalizeClassFragment(parameter.type?.getText(sourceFile) ?? ""),
    optional: !!parameter.questionToken || parameter.initializer !== undefined,
    rest: parameter.dotDotDotToken !== undefined,
  }));
}

function parseClassCallableMember(
  key: string,
  declaration: ts.SignatureDeclarationBase,
  sourceFile: ts.SourceFile,
  returnType: string,
): ParsedClassCallableMember {
  return {
    kind: "callable",
    key,
    typeParameters: normalizeClassFragment(
      declaration.typeParameters
        ?.map((typeParameter) => typeParameter.getText(sourceFile))
        .join(", ") ?? "",
    ),
    params: parseClassParameters(declaration.parameters, sourceFile),
    returnType: normalizeClassFragment(returnType),
  };
}

function parseClassPropertyMember(
  key: string,
  type: string,
  optional: boolean,
  isReadonly: boolean,
): ParsedClassPropertyMember {
  return {
    kind: "property",
    key,
    type: normalizeClassFragment(type),
    optional,
    isReadonly,
  };
}

function parseConstructorParameterProperties(
  constructor: ts.ConstructorDeclaration,
  sourceFile: ts.SourceFile,
): ParsedClassPropertyMember[] {
  const properties: ParsedClassPropertyMember[] = [];

  for (const parameter of constructor.parameters) {
    if (!isParameterProperty(parameter)) {
      continue;
    }

    const visibility = getClassMemberVisibility(parameter);
    if (visibility === "private") {
      continue;
    }

    properties.push(
      parseClassPropertyMember(
        `property:false:${visibility}:false:${parameter.name.getText(sourceFile)}`,
        parameter.type?.getText(sourceFile) ?? "",
        !!parameter.questionToken || parameter.initializer !== undefined,
        hasModifier(parameter, ts.SyntaxKind.ReadonlyKeyword),
      ),
    );
  }

  return properties;
}

function parseClassSignature(classText: string): ParsedClassSignature | null {
  const sourceFile = ts.createSourceFile(
    "class.ts",
    classText,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );

  let declaration: ts.ClassDeclaration | undefined;
  ts.forEachChild(sourceFile, (node) => {
    if (ts.isClassDeclaration(node) && !declaration) {
      declaration = node;
    }
  });

  if (!declaration || !declaration.name) {
    return null;
  }

  const members = new Map<string, ParsedClassMember[]>();

  for (const member of declaration.members) {
    if (ts.isConstructorDeclaration(member)) {
      addParsedClassMember(
        members,
        parseClassCallableMember(
          `constructor:${getClassMemberVisibility(member)}`,
          member,
          sourceFile,
          "",
        ),
      );
      for (const property of parseConstructorParameterProperties(
        member,
        sourceFile,
      )) {
        addParsedClassMember(members, property);
      }
      continue;
    }

    if (isPrivateClassMember(member)) {
      continue;
    }

    const isStatic = hasModifier(member, ts.SyntaxKind.StaticKeyword);
    const visibility = getClassMemberVisibility(member);
    const isAbstract = hasModifier(member, ts.SyntaxKind.AbstractKeyword);

    if (ts.isPropertyDeclaration(member) && member.name) {
      addParsedClassMember(
        members,
        parseClassPropertyMember(
          `property:${isStatic}:${visibility}:${isAbstract}:${member.name.getText(sourceFile)}`,
          member.type?.getText(sourceFile) ?? "",
          !!member.questionToken,
          hasModifier(member, ts.SyntaxKind.ReadonlyKeyword),
        ),
      );
      continue;
    }

    if (ts.isMethodDeclaration(member)) {
      addParsedClassMember(
        members,
        parseClassCallableMember(
          `method:${isStatic}:${visibility}:${isAbstract}:${member.name.getText(sourceFile)}`,
          member,
          sourceFile,
          member.type?.getText(sourceFile) ?? "",
        ),
      );
      continue;
    }

    if (ts.isGetAccessorDeclaration(member)) {
      addParsedClassMember(
        members,
        parseClassCallableMember(
          `get:${isStatic}:${visibility}:${isAbstract}:${member.name.getText(sourceFile)}`,
          member,
          sourceFile,
          member.type?.getText(sourceFile) ?? "",
        ),
      );
      continue;
    }

    if (ts.isSetAccessorDeclaration(member)) {
      addParsedClassMember(
        members,
        parseClassCallableMember(
          `set:${isStatic}:${visibility}:${isAbstract}:${member.name.getText(sourceFile)}`,
          member,
          sourceFile,
          "",
        ),
      );
      continue;
    }

    if (ts.isIndexSignatureDeclaration(member)) {
      addParsedClassMember(
        members,
        parseClassCallableMember(
          `index:${visibility}:${isAbstract}`,
          member,
          sourceFile,
          member.type?.getText(sourceFile) ?? "",
        ),
      );
    }
  }

  return {
    name: declaration.name.text,
    typeParameters: normalizeClassFragment(
      declaration.typeParameters
        ?.map((typeParameter) => typeParameter.getText(sourceFile))
        .join(", ") ?? "",
    ),
    heritage: normalizeClassFragment(
      declaration.heritageClauses
        ?.map((heritageClause) => heritageClause.getText(sourceFile))
        .join(" ") ?? "",
    ),
    isAbstract: hasModifier(declaration, ts.SyntaxKind.AbstractKeyword),
    members,
  };
}

function areParsedClassSignaturesCompatible(
  oldParsed: ParsedClassSignature,
  newParsed: ParsedClassSignature,
): boolean {
  if (
    oldParsed.name !== newParsed.name ||
    oldParsed.typeParameters !== newParsed.typeParameters ||
    oldParsed.heritage !== newParsed.heritage ||
    oldParsed.isAbstract !== newParsed.isAbstract
  ) {
    return false;
  }

  for (const [key, oldMembers] of oldParsed.members) {
    const newMembers = newParsed.members.get(key);
    if (!newMembers) {
      return false;
    }

    const matchedNewMembers = new Set<number>();
    for (const oldMember of oldMembers) {
      const matchIndex = newMembers.findIndex((newMember, index) => {
        return (
          !matchedNewMembers.has(index) &&
          areParsedClassMembersCompatible(oldMember, newMember)
        );
      });

      if (matchIndex === -1) {
        return false;
      }

      matchedNewMembers.add(matchIndex);
    }
  }

  return true;
}

function areParsedClassMembersCompatible(
  oldMember: ParsedClassMember,
  newMember: ParsedClassMember,
): boolean {
  if (oldMember.kind !== newMember.kind) {
    return false;
  }

  if (oldMember.kind === "property" && newMember.kind === "property") {
    if (oldMember.isReadonly !== newMember.isReadonly) {
      return false;
    }

    if (oldMember.optional !== newMember.optional) {
      return false;
    }

    if (oldMember.type === newMember.type) {
      return true;
    }

    return isUnionTypeWidening(oldMember.type, newMember.type);
  }

  if (oldMember.kind === "callable" && newMember.kind === "callable") {
    if (
      oldMember.typeParameters !== newMember.typeParameters ||
      oldMember.returnType !== newMember.returnType
    ) {
      return false;
    }

    for (let i = 0; i < oldMember.params.length; i++) {
      const oldParam = oldMember.params[i];
      const newParam = newMember.params[i];

      if (!newParam) {
        return false;
      }

      if (oldParam.type !== newParam.type || oldParam.rest !== newParam.rest) {
        return false;
      }

      if (oldParam.optional && !newParam.optional) {
        return false;
      }
    }

    for (let i = oldMember.params.length; i < newMember.params.length; i++) {
      const newParam = newMember.params[i];
      if (!newParam.optional && !newParam.rest) {
        return false;
      }
    }

    return true;
  }

  return false;
}

/**
 * Finds the first difference between two strings
 */
function findDifference(before: string, after: string): string {
  const maxLen = Math.max(before.length, after.length);
  let diffStart = -1;

  for (let i = 0; i < maxLen; i++) {
    if (before[i] !== after[i]) {
      diffStart = i;
      break;
    }
  }

  if (diffStart === -1) {
    return "Strings are identical after normalization";
  }

  const contextStart = Math.max(0, diffStart - 50);
  const contextEnd = Math.min(maxLen, diffStart + 200);

  const beforeContext = before.substring(contextStart, contextEnd);
  const afterContext = after.substring(contextStart, contextEnd);

  return `First difference at position ${diffStart}:\n    Before: ...${beforeContext}...\n    After:  ...${afterContext}...`;
}

describe("internal instrumentation API compatibility", () => {
  const published = new Map<string, ExportedSymbol>([
    [
      "ChannelHandlers",
      {
        name: "ChannelHandlers",
        kind: "interface",
        signature: "interface ChannelHandlers { start(): void; }",
      },
    ],
    [
      "BasePlugin",
      {
        name: "BasePlugin",
        kind: "class",
        signature: `declare class BasePlugin {
  protected subscribe(): void;
}`,
      },
    ],
    [
      "BraintrustPlugin",
      {
        name: "BraintrustPlugin",
        kind: "interface",
        signature: "interface BraintrustPlugin { enable(): void; }",
      },
    ],
  ]);
  const current = new Map<string, ExportedSymbol>([
    [
      "BasePlugin",
      {
        name: "BasePlugin",
        kind: "class",
        signature: "declare class BasePlugin {}",
      },
    ],
    ["BraintrustPlugin", published.get("BraintrustPlugin")!],
  ]);

  test("allows removing and changing internal plugin exports", () => {
    expect(
      compareExports(published, current, "dist/instrumentation/index.d.ts"),
    ).toEqual({ removed: [], added: [], modified: [] });
  });

  test("still checks public instrumentation exports", () => {
    const result = compareExports(
      published,
      new Map(),
      "dist/instrumentation/index.d.ts",
    );
    expect(result.removed.map(({ name }) => name)).toEqual([
      "BraintrustPlugin",
    ]);
  });

  test("does not exempt matching names in other entrypoints", () => {
    const result = compareExports(published, current, "dist/index.d.ts");
    expect(result.removed.map(({ name }) => name)).toEqual(["ChannelHandlers"]);
    expect(result.modified.map(({ name }) => name)).toEqual(["BasePlugin"]);
  });
});

describe("isUnionTypeWidening", () => {
  test("should recognize single type becoming union", () => {
    const result = isUnionTypeWidening("string", "string | number");
    expect(result).toBe(true);
  });

  test("should recognize type not in union", () => {
    const result = isUnionTypeWidening("boolean", "string | number");
    expect(result).toBe(false);
  });

  test("should handle complex types in union", () => {
    const result = isUnionTypeWidening("string", "string | URL");
    expect(result).toBe(true);
  });

  test("should handle union to larger union", () => {
    const result = isUnionTypeWidening(
      "string | number",
      "string | number | boolean",
    );
    expect(result).toBe(true);
  });

  test("should reject narrowing union", () => {
    const result = isUnionTypeWidening("string | number", "string");
    expect(result).toBe(false);
  });

  test("should reject non-union to non-union change", () => {
    const result = isUnionTypeWidening("string", "number");
    expect(result).toBe(false);
  });
});

describe("areInterfaceSignaturesCompatible", () => {
  test("should allow adding optional fields to interface", () => {
    const oldInterface = `export interface FeatureOptions<Enabled> { enabled?: Enabled; metadata?: Record<string, any>; }`;
    const newInterface = `export interface FeatureOptions<Enabled> { enabled?: Enabled; metadata?: Record<string, any>; link?: string; }`;

    const result = areInterfaceSignaturesCompatible(oldInterface, newInterface);
    expect(result).toBe(true);
  });

  test("should allow adding optional fields to nested object interface fields", () => {
    const oldInterface = `export interface InstrumentationConfig { integrations?: { openai?: boolean; cohere?: boolean; }; }`;
    const newInterface = `export interface InstrumentationConfig { integrations?: { openai?: boolean; cohere?: boolean; langchain?: boolean; }; }`;

    const result = areInterfaceSignaturesCompatible(oldInterface, newInterface);
    expect(result).toBe(true);
  });

  test("should reject removing fields from interface", () => {
    const oldInterface = `export interface FeatureOptions<Enabled> { enabled?: Enabled; metadata?: Record<string, any>; }`;
    const newInterface = `export interface FeatureOptions<Enabled> { enabled?: Enabled; }`;

    const result = areInterfaceSignaturesCompatible(oldInterface, newInterface);
    expect(result).toBe(false);
  });

  test("should reject adding required fields to interface", () => {
    const oldInterface = `export interface FeatureOptions<Enabled> { enabled?: Enabled; }`;
    const newInterface = `export interface FeatureOptions<Enabled> { enabled?: Enabled; requiredField: string; }`;

    const result = areInterfaceSignaturesCompatible(oldInterface, newInterface);
    expect(result).toBe(false);
  });

  test("should reject changing field types in interface", () => {
    const oldInterface = `export interface FeatureOptions<Enabled> { enabled?: Enabled; metadata?: Record<string, any>; }`;
    const newInterface = `export interface FeatureOptions<Enabled> { enabled?: Enabled; metadata?: string; }`;

    const result = areInterfaceSignaturesCompatible(oldInterface, newInterface);
    expect(result).toBe(false);
  });

  test("should allow making required field optional", () => {
    const oldInterface = `export interface FeatureOptions<Enabled> { enabled: Enabled; }`;
    const newInterface = `export interface FeatureOptions<Enabled> { enabled?: Enabled; }`;

    const result = areInterfaceSignaturesCompatible(oldInterface, newInterface);
    expect(result).toBe(true);
  });

  test("should reject making optional field required", () => {
    const oldInterface = `export interface FeatureOptions<Enabled> { enabled?: Enabled; }`;
    const newInterface = `export interface FeatureOptions<Enabled> { enabled: Enabled; }`;

    const result = areInterfaceSignaturesCompatible(oldInterface, newInterface);
    expect(result).toBe(false);
  });

  test("should allow widening field type to union (single type to union)", () => {
    const oldInterface = `export interface EvalOptions<Parameters> { parameters?: Parameters; }`;
    const newInterface = `export interface EvalOptions<Parameters> { parameters?: Parameters | RemoteEvalParameters<boolean, boolean, InferParameters<Parameters>> | Promise<RemoteEvalParameters<boolean, boolean, InferParameters<Parameters>>>; }`;

    const result = areInterfaceSignaturesCompatible(oldInterface, newInterface);
    expect(result).toBe(true);
  });

  test("should allow widening field type to union (simple case)", () => {
    const oldInterface = `export interface Config { value: string; }`;
    const newInterface = `export interface Config { value: string | number; }`;

    const result = areInterfaceSignaturesCompatible(oldInterface, newInterface);
    expect(result).toBe(true);
  });

  test("should allow adding an optional field to a documented interface", () => {
    const oldInterface = `interface LoginOptions {
      appUrl?: string;
      apiKey?: string;
      orgName?: string;
      fetch?: typeof globalThis.fetch;
      noExitFlush?: boolean;
      onFlushError?: (error: unknown) => void;
      disableSpanCache?: boolean;
    }`;
    const newInterface = `interface LoginOptions {
      appUrl?: string;
      apiKey?: string;
      orgName?: string;
      fetch?: typeof globalThis.fetch;
      noExitFlush?: boolean;
      onFlushError?: (error: unknown) => void;
      disableSpanCache?: boolean;
      debugLogLevel?: DebugLogLevel | false;
    }`;

    const result = areInterfaceSignaturesCompatible(oldInterface, newInterface);
    expect(result).toBe(true);
  });

  test("should reject narrowing field type from union", () => {
    const oldInterface = `export interface Config { value: string | number; }`;
    const newInterface = `export interface Config { value: string; }`;

    const result = areInterfaceSignaturesCompatible(oldInterface, newInterface);
    expect(result).toBe(false);
  });

  test("should allow adding optional property to an inline object literal field", () => {
    // Real-world case: adding `mastra?: boolean` to InstrumentationConfig.integrations
    const oldInterface = `export interface InstrumentationConfig { integrations?: { openai?: boolean; openaiCodexSDK?: boolean; }; }`;
    const newInterface = `export interface InstrumentationConfig { integrations?: { openai?: boolean; openaiCodexSDK?: boolean; mastra?: boolean; }; }`;

    const result = areInterfaceSignaturesCompatible(oldInterface, newInterface);
    expect(result).toBe(true);
  });

  test("should reject adding required property to an inline object literal field", () => {
    const oldInterface = `export interface Config { options: { foo?: string; }; }`;
    const newInterface = `export interface Config { options: { foo?: string; bar: number; }; }`;

    const result = areInterfaceSignaturesCompatible(oldInterface, newInterface);
    expect(result).toBe(false);
  });

  test("should reject removing property from an inline object literal field", () => {
    const oldInterface = `export interface Config { options: { foo?: string; bar?: number; }; }`;
    const newInterface = `export interface Config { options: { foo?: string; }; }`;

    const result = areInterfaceSignaturesCompatible(oldInterface, newInterface);
    expect(result).toBe(false);
  });

  test("should allow adding optional property to a deeply nested inline object literal field", () => {
    const oldInterface = `export interface Config { outer: { inner: { a?: string; }; }; }`;
    const newInterface = `export interface Config { outer: { inner: { a?: string; b?: number; }; }; }`;

    const result = areInterfaceSignaturesCompatible(oldInterface, newInterface);
    expect(result).toBe(true);
  });

  test("should allow adding a new method to an interface", () => {
    // Real-world case: adding `inject(carrier?)` to the Span interface.
    const oldInterface = `export interface Span { export(): Promise<string>; link(): string; }`;
    const newInterface = `export interface Span { export(): Promise<string>; inject(carrier?: Record<string, string>): Record<string, string>; link(): string; }`;

    const result = areInterfaceSignaturesCompatible(oldInterface, newInterface);
    expect(result).toBe(true);
  });

  test("should reject removing a method from an interface", () => {
    const oldInterface = `export interface Span { export(): Promise<string>; link(): string; }`;
    const newInterface = `export interface Span { export(): Promise<string>; }`;

    const result = areInterfaceSignaturesCompatible(oldInterface, newInterface);
    expect(result).toBe(false);
  });

  test("should allow widening a method parameter type to a union", () => {
    const oldInterface = `export interface Api { run(parent: string): void; }`;
    const newInterface = `export interface Api { run(parent: string | PropagationContext): void; }`;

    const result = areInterfaceSignaturesCompatible(oldInterface, newInterface);
    expect(result).toBe(true);
  });

  test("should reject narrowing a method parameter type", () => {
    const oldInterface = `export interface Api { run(parent: string | PropagationContext): void; }`;
    const newInterface = `export interface Api { run(parent: string): void; }`;

    const result = areInterfaceSignaturesCompatible(oldInterface, newInterface);
    expect(result).toBe(false);
  });

  test("should reject changing a method return type", () => {
    const oldInterface = `export interface Api { run(): void; }`;
    const newInterface = `export interface Api { run(): string; }`;

    const result = areInterfaceSignaturesCompatible(oldInterface, newInterface);
    expect(result).toBe(false);
  });

  test("should allow adding an optional parameter to a method", () => {
    const oldInterface = `export interface Api { run(): void; }`;
    const newInterface = `export interface Api { run(opts?: Options): void; }`;

    const result = areInterfaceSignaturesCompatible(oldInterface, newInterface);
    expect(result).toBe(true);
  });

  test("should reject adding a required parameter to a method", () => {
    const oldInterface = `export interface Api { run(): void; }`;
    const newInterface = `export interface Api { run(opts: Options): void; }`;

    const result = areInterfaceSignaturesCompatible(oldInterface, newInterface);
    expect(result).toBe(false);
  });
});

describe("areClassSignaturesCompatible", () => {
  test("should allow adding private members and an optional constructor parameter", () => {
    const oldClass = `export declare class Dataset {
      private readonly lazyMetadata;
      private readonly __braintrust_dataset_marker;
      constructor(
        private state: BraintrustState,
        lazyMetadata: LazyValue<ProjectDatasetMetadata>,
        pinnedVersion?: string,
      );
      version(options?: { batchSize?: number }): Promise<string | undefined>;
    }`;
    const newClass = `export declare class Dataset {
      private readonly lazyMetadata;
      private lazyPinnedVersion?: LazyValue<string | undefined>;
      private pinnedEnvironment?: string;
      private pinnedSnapshotName?: string;
      private readonly __braintrust_dataset_marker;
      constructor(
        private state: BraintrustState,
        lazyMetadata: LazyValue<ProjectDatasetMetadata>,
        pinnedVersion?: string,
        pinState?: DatasetPinState,
      );
      version(options?: { batchSize?: number }): Promise<string | undefined>;
    }`;

    expect(areClassSignaturesCompatible(oldClass, newClass)).toBe(true);
  });

  test("should allow adding an optional method parameter", () => {
    const oldClass = `export declare class Example {
      run(input: string): Promise<void>;
    }`;
    const newClass = `export declare class Example {
      run(input: string, options?: { retries?: number }): Promise<void>;
    }`;

    expect(areClassSignaturesCompatible(oldClass, newClass)).toBe(true);
  });

  test("should use parsed fallback when private members shift public member positions", () => {
    const oldClass = `export declare class Example {
      alpha(first: string, second: number): Promise<{ ok: true }>;
      beta(value?: boolean): void;
    }`;
    const newClass = `export declare class Example {
      private cacheOne?: string;
      private cacheTwo?: string;
      private cacheThree?: string;
      alpha(first: string, second: number): Promise<{ ok: true }>;
      beta(value?: boolean): void;
    }`;

    expect(areClassSignaturesCompatible(oldClass, newClass)).toBe(true);
  });

  test("should ignore class member ordering", () => {
    const oldClass = `export declare class Example {
      alpha(): void;
      protected beta(value: string): number;
    }`;
    const newClass = `export declare class Example {
      protected beta(value: string): number;
      alpha(): void;
    }`;

    expect(areClassSignaturesCompatible(oldClass, newClass)).toBe(true);
  });

  test("should reject adding a required constructor parameter when fallback runs", () => {
    const oldClass = `export declare class Example {
      constructor(value: string);
      run(input: string): void;
    }`;
    const newClass = `export declare class Example {
      private cacheOne?: string;
      private cacheTwo?: string;
      private cacheThree?: string;
      constructor(value: string, version: number);
      run(input: string): void;
    }`;

    expect(areClassSignaturesCompatible(oldClass, newClass)).toBe(false);
  });
});

test("only unwraps Readonly parameters that accept the same arguments", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "braintrust-readonly-"));
  try {
    const declarations = `
      type Options<T> = { value: T };
      type Items = string[];
      export function init<T>(options?: Readonly<Options<T>>): void;
      export function items(input: Readonly<Items>): void;
      export function result(): Readonly<Options<string>>;
    `;
    const before = path.join(dir, "before.d.ts");
    const after = path.join(dir, "after.d.ts");
    fs.writeFileSync(before, declarations);
    fs.writeFileSync(
      after,
      declarations.replace(/Readonly<(Options<\w+>|Items)>/g, "$1"),
    );
    const program = ts.createProgram([before, after], { strict: true });
    const comparison = compareExports(
      extractExportsFromDts(program, before),
      extractExportsFromDts(program, after),
      "index.d.ts",
    );
    expect(comparison.modified.map(({ name }) => name).sort()).toEqual([
      "items",
      "result",
    ]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("areFunctionSignaturesCompatible", () => {
  test("should allow adding optional parameter at end", () => {
    const oldFn = `export function foo(a: string): void`;
    const newFn = `export function foo(a: string, b?: number): void`;
    expect(areFunctionSignaturesCompatible(oldFn, newFn)).toBe(true);
  });

  test("should allow adding parameter with default value at end", () => {
    const oldFn = `export function foo(a: string): void`;
    const newFn = `export function foo(a: string, b: number = 5): void`;
    expect(areFunctionSignaturesCompatible(oldFn, newFn)).toBe(true);
  });

  test("should allow making required parameter optional", () => {
    const oldFn = `export function foo(a: string, b: number): void`;
    const newFn = `export function foo(a: string, b?: number): void`;
    expect(areFunctionSignaturesCompatible(oldFn, newFn)).toBe(true);
  });

  test("should allow adding default value to parameter", () => {
    const oldFn = `export function foo(a: string, b: number): void`;
    const newFn = `export function foo(a: string, b: number = 10): void`;
    expect(areFunctionSignaturesCompatible(oldFn, newFn)).toBe(true);
  });

  test("should reject removing parameter", () => {
    const oldFn = `export function foo(a: string, b: number): void`;
    const newFn = `export function foo(a: string): void`;
    expect(areFunctionSignaturesCompatible(oldFn, newFn)).toBe(false);
  });

  test("should reject adding required parameter", () => {
    const oldFn = `export function foo(a: string): void`;
    const newFn = `export function foo(a: string, b: number): void`;
    expect(areFunctionSignaturesCompatible(oldFn, newFn)).toBe(false);
  });

  test("should reject making optional parameter required", () => {
    const oldFn = `export function foo(a: string, b?: number): void`;
    const newFn = `export function foo(a: string, b: number): void`;
    expect(areFunctionSignaturesCompatible(oldFn, newFn)).toBe(false);
  });

  test("should reject changing parameter type", () => {
    const oldFn = `export function foo(a: string): void`;
    const newFn = `export function foo(a: number): void`;
    expect(areFunctionSignaturesCompatible(oldFn, newFn)).toBe(false);
  });

  test("should reject changing return type", () => {
    const oldFn = `export function foo(a: string): void`;
    const newFn = `export function foo(a: string): number`;
    expect(areFunctionSignaturesCompatible(oldFn, newFn)).toBe(false);
  });

  test("should allow widening a parameter type to a union", () => {
    // Real-world case: `withParent(parent: string)` ->
    // `withParent(parent: string | PropagationContext)`.
    const oldFn = `export function withParent<R>(parent: string, callback: () => R): R`;
    const newFn = `export function withParent<R>(parent: string | PropagationContext, callback: () => R): R`;
    expect(areFunctionSignaturesCompatible(oldFn, newFn)).toBe(true);
  });

  test("should reject narrowing a parameter type from a union", () => {
    const oldFn = `export function foo(a: string | number): void`;
    const newFn = `export function foo(a: string): void`;
    expect(areFunctionSignaturesCompatible(oldFn, newFn)).toBe(false);
  });

  test("should allow widening a field inside an options-object parameter", () => {
    // Real-world case: getSpanParentObject's options param widens its nested
    // `parent?` field from `string` to `string | PropagationContext`.
    const oldFn = `export function getSpanParentObject<Mode extends boolean>(options?: ModeArg<Mode> & OptionalStateArg & { parent?: string; }): Span`;
    const newFn = `export function getSpanParentObject<Mode extends boolean>(options?: ModeArg<Mode> & OptionalStateArg & { parent?: string | PropagationContext; }): Span`;
    expect(areFunctionSignaturesCompatible(oldFn, newFn)).toBe(true);
  });

  test("should reject adding a required field to an options-object parameter", () => {
    const oldFn = `export function foo(options?: { a?: string; }): void`;
    const newFn = `export function foo(options?: { a?: string; b: number; }): void`;
    expect(areFunctionSignaturesCompatible(oldFn, newFn)).toBe(false);
  });

  test("should handle a parameter whose type is an arrow function", () => {
    const oldFn = `export function withParent<R>(parent: string, callback: () => R, state?: BraintrustState | undefined): R`;
    const newFn = `export function withParent<R>(parent: string | PropagationContext, callback: () => R, state?: BraintrustState | undefined): R`;
    expect(areFunctionSignaturesCompatible(oldFn, newFn)).toBe(true);
  });
});

describe("areTypeAliasSignaturesCompatible", () => {
  test("should allow widening union type", () => {
    const oldType = `export type Foo = string`;
    const newType = `export type Foo = string | number`;
    expect(areTypeAliasSignaturesCompatible(oldType, newType)).toBe(true);
  });

  test("should allow adding more union members", () => {
    const oldType = `export type Status = "pending" | "complete"`;
    const newType = `export type Status = "pending" | "complete" | "error"`;
    expect(areTypeAliasSignaturesCompatible(oldType, newType)).toBe(true);
  });

  test("should allow adding optional properties to object type", () => {
    const oldType = `export type Config = { host: string; port: number; }`;
    const newType = `export type Config = { host: string; port: number; timeout?: number; }`;
    expect(areTypeAliasSignaturesCompatible(oldType, newType)).toBe(true);
  });

  test("should reject narrowing union type", () => {
    const oldType = `export type Foo = string | number`;
    const newType = `export type Foo = string`;
    expect(areTypeAliasSignaturesCompatible(oldType, newType)).toBe(false);
  });

  test("should reject removing union members", () => {
    const oldType = `export type Status = "pending" | "complete" | "error"`;
    const newType = `export type Status = "pending" | "complete"`;
    expect(areTypeAliasSignaturesCompatible(oldType, newType)).toBe(false);
  });

  test("should reject removing properties from object type", () => {
    const oldType = `export type Config = { host: string; port: number; timeout: number; }`;
    const newType = `export type Config = { host: string; port: number; }`;
    expect(areTypeAliasSignaturesCompatible(oldType, newType)).toBe(false);
  });

  test("should reject adding required property to object type", () => {
    const oldType = `export type Config = { host: string; }`;
    const newType = `export type Config = { host: string; port: number; }`;
    expect(areTypeAliasSignaturesCompatible(oldType, newType)).toBe(false);
  });

  test("should reject complete type change", () => {
    const oldType = `export type Foo = string`;
    const newType = `export type Foo = { value: string }`;
    expect(areTypeAliasSignaturesCompatible(oldType, newType)).toBe(false);
  });

  test("should allow widening object type property to union", () => {
    const oldType = `export type Config = { host: string; port: number; }`;
    const newType = `export type Config = { host: string | URL; port: number; }`;
    expect(areTypeAliasSignaturesCompatible(oldType, newType)).toBe(true);
  });

  test("should allow adding optional field to object type (EvaluatorFile scenario)", () => {
    const oldType = `export type EvaluatorFile = { functions: CodeFunction[]; prompts: CodePrompt[]; evaluators: { [evalName: string]: { evaluator: EvaluatorDef; }; }; reporters: { [reporterName: string]: ReporterDef; }; }`;
    const newType = `export type EvaluatorFile = { functions: CodeFunction[]; prompts: CodePrompt[]; parameters?: CodeParameters[]; evaluators: { [evalName: string]: { evaluator: EvaluatorDef; }; }; reporters: { [reporterName: string]: ReporterDef; }; }`;
    expect(areTypeAliasSignaturesCompatible(oldType, newType)).toBe(true);
  });

  test("should allow adding optional properties inside an intersection object member", () => {
    const oldType = `export type InitOptions<IsOpen extends boolean> = FullLoginOptions & { experiment?: string; description?: string; dataset?: AnyDataset | DatasetRef; update?: boolean; } & InitOpenOption<IsOpen>`;
    const newType = `export type InitOptions<IsOpen extends boolean> = FullLoginOptions & { experiment?: string; description?: string; dataset?: AnyDataset | DatasetRef; parameters?: ParametersRef | RemoteEvalParameters<boolean, boolean>; update?: boolean; } & InitOpenOption<IsOpen>`;
    expect(areTypeAliasSignaturesCompatible(oldType, newType)).toBe(true);
  });
});

describe("areEnumSignaturesCompatible", () => {
  test("should allow adding new enum value", () => {
    const oldEnum = `export enum Color { Red = "red", Blue = "blue" }`;
    const newEnum = `export enum Color { Red = "red", Blue = "blue", Green = "green" }`;
    expect(areEnumSignaturesCompatible(oldEnum, newEnum)).toBe(true);
  });

  test("should allow adding enum value with numeric assignment", () => {
    const oldEnum = `export enum Status { Pending = 0, Complete = 1 }`;
    const newEnum = `export enum Status { Pending = 0, Complete = 1, Error = 2 }`;
    expect(areEnumSignaturesCompatible(oldEnum, newEnum)).toBe(true);
  });

  test("should allow adding new enum value with declare syntax", () => {
    const oldEnum = `declare enum SpanTypeAttribute { LLM = "llm", SCORE = "score", FUNCTION = "function", EVAL = "eval", TASK = "task", TOOL = "tool" }`;
    const newEnum = `declare enum SpanTypeAttribute { LLM = "llm", SCORE = "score", FUNCTION = "function", EVAL = "eval", TASK = "task", TOOL = "tool", AUTOMATION = "automation", FACET = "facet", PREPROCESSOR = "preprocessor" }`;
    expect(areEnumSignaturesCompatible(oldEnum, newEnum)).toBe(true);
  });

  test("should reject removing enum value", () => {
    const oldEnum = `export enum Color { Red = "red", Blue = "blue", Green = "green" }`;
    const newEnum = `export enum Color { Red = "red", Blue = "blue" }`;
    expect(areEnumSignaturesCompatible(oldEnum, newEnum)).toBe(false);
  });

  test("should reject changing enum value assignment", () => {
    const oldEnum = `export enum Color { Red = "red", Blue = "blue" }`;
    const newEnum = `export enum Color { Red = "crimson", Blue = "blue" }`;
    expect(areEnumSignaturesCompatible(oldEnum, newEnum)).toBe(false);
  });

  test("should reject changing enum value to different type", () => {
    const oldEnum = `export enum Status { Pending = 0, Complete = 1 }`;
    const newEnum = `export enum Status { Pending = "pending", Complete = 1 }`;
    expect(areEnumSignaturesCompatible(oldEnum, newEnum)).toBe(false);
  });
});

describe("areConstArraySignaturesCompatible", () => {
  test("should allow adding new values at the end of const array", () => {
    const oldSig = `declare const spanTypeAttributeValues: readonly ["llm", "score", "function", "eval", "task", "tool"];`;
    const newSig = `declare const spanTypeAttributeValues: readonly ["llm", "score", "function", "eval", "task", "tool", "automation", "facet", "preprocessor"];`;
    expect(areConstArraySignaturesCompatible(oldSig, newSig)).toBe(true);
  });

  test("should allow adding single value at end", () => {
    const oldSig = `export const values: readonly ["a", "b"];`;
    const newSig = `export const values: readonly ["a", "b", "c"];`;
    expect(areConstArraySignaturesCompatible(oldSig, newSig)).toBe(true);
  });

  test("should reject removing values from const array", () => {
    const oldSig = `declare const values: readonly ["a", "b", "c"];`;
    const newSig = `declare const values: readonly ["a", "b"];`;
    expect(areConstArraySignaturesCompatible(oldSig, newSig)).toBe(false);
  });

  test("should reject reordering values in const array", () => {
    const oldSig = `declare const values: readonly ["a", "b", "c"];`;
    const newSig = `declare const values: readonly ["a", "c", "b"];`;
    expect(areConstArraySignaturesCompatible(oldSig, newSig)).toBe(false);
  });

  test("should reject changing existing values", () => {
    const oldSig = `declare const values: readonly ["a", "b"];`;
    const newSig = `declare const values: readonly ["a", "x"];`;
    expect(areConstArraySignaturesCompatible(oldSig, newSig)).toBe(false);
  });

  test("should handle identical arrays", () => {
    const oldSig = `declare const values: readonly ["a", "b"];`;
    const newSig = `declare const values: readonly ["a", "b"];`;
    expect(areConstArraySignaturesCompatible(oldSig, newSig)).toBe(true);
  });
});

interface BreakingChanges {
  removed: ExportedSymbol[];
  modified: Array<{
    name: string;
    before: string;
    after: string;
    kind: string;
  }>;
}

/**
 * Finds new breaking changes that exist in current but not in baseline.
 * This allows us to only fail on NEW breaking changes introduced by the PR.
 */
function findNewBreakingChanges(
  baselineChanges: BreakingChanges,
  currentChanges: BreakingChanges,
  baselineExports?: Map<string, ExportedSymbol>,
  currentExports?: Map<string, ExportedSymbol>,
): BreakingChanges {
  // Find removed exports in current that don't exist in baseline
  const newRemoved = currentChanges.removed.filter(
    (exp) => !baselineChanges.removed.some((b) => b.name === exp.name),
  );

  // Find modified exports in current that don't exist in baseline
  // Also exclude exports that normalize to the same signature (not actually breaking)
  const newModified = currentChanges.modified.filter((exp) => {
    // Check if this export exists in baseline with same name
    const baselineMod = baselineChanges.modified.find(
      (b) => b.name === exp.name,
    );

    if (baselineMod) {
      // It exists in baseline modified - check if the "after" signatures normalize to the same thing
      // If they do, it's the same breaking change that's already in main, not a new one
      const baselineAfterNorm = normalizeTypeReference(
        baselineMod.after.replace(/\s+/g, " ").trim(),
      );
      const currentAfterNorm = normalizeTypeReference(
        exp.after.replace(/\s+/g, " ").trim(),
      );

      // Only consider it "new" if normalized "after" signatures are different
      return baselineAfterNorm !== currentAfterNorm;
    }

    // Not in baseline modified list - check if it exists in baseline exports
    // If it does and normalized signatures match, it's not a new breaking change
    if (baselineExports && currentExports) {
      const baselineExp = baselineExports.get(exp.name);
      const currentExp = currentExports.get(exp.name);

      if (baselineExp && currentExp) {
        // Both exist - check if normalized signatures match
        const baselineNorm = normalizeTypeReference(
          baselineExp.signature.replace(/\s+/g, " ").trim(),
        );
        const currentNorm = normalizeTypeReference(
          currentExp.signature.replace(/\s+/g, " ").trim(),
        );

        // If they normalize to the same, it's not a new breaking change
        if (baselineNorm === currentNorm) {
          return false;
        }
      }
    }

    // Not in baseline at all, or signatures don't match - it's new
    return true;
  });

  return { removed: newRemoved, modified: newModified };
}

describe("API Compatibility", () => {
  let tempDir: string;
  let publishedVersion: string;
  let currentVersion: string;
  let versionBumpType: "major" | "minor" | "patch" | "none";

  beforeAll(async () => {
    // Load entrypoints from the package contract
    ENTRYPOINTS = getEntrypointsFromPackageExports(
      path.join(__dirname, "../.."),
    );
    console.log(
      `Loaded ${ENTRYPOINTS.length} entrypoints from package.json:`,
      ENTRYPOINTS.map((e) => e.name).join(", "),
    );

    // Get current version from package.json
    const packageJsonPath = path.join(__dirname, "..", "..", "package.json");
    const packageJson = JSON.parse(fs.readFileSync(packageJsonPath, "utf-8"));
    currentVersion = packageJson.version;

    // Get latest published version from npm
    try {
      publishedVersion = execSync("npm view braintrust version", {
        encoding: "utf-8",
      }).trim();
    } catch {
      console.warn(
        "Could not fetch published version from npm. Skipping API compatibility test.",
      );
      publishedVersion = "";
      return;
    }

    // Determine version bump type
    const publishedVersionInfo = parseVersion(publishedVersion);
    const currentVersionInfo = parseVersion(currentVersion);
    const packageVersionBumpType = getVersionBumpType(
      publishedVersionInfo,
      currentVersionInfo,
    );
    const changesetBumpType = getChangesetBumpType("braintrust");
    const bumpPriority = { none: 0, patch: 1, minor: 2, major: 3 } as const;
    versionBumpType =
      changesetBumpType &&
      bumpPriority[changesetBumpType] > bumpPriority[packageVersionBumpType]
        ? changesetBumpType
        : packageVersionBumpType;

    console.log(`Published version: ${publishedVersion}`);
    console.log(`Current version: ${currentVersion}`);
    console.log(`Changeset bump type: ${changesetBumpType ?? "none"}`);
    console.log(`Version bump type: ${versionBumpType}`);

    // Create temp directory for downloaded package
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "braintrust-api-test-"));

    // Download and extract published package
    const packOutput = execSync(`npm pack braintrust@${publishedVersion}`, {
      encoding: "utf-8",
      cwd: tempDir,
    }).trim();

    const tarballPath = path.join(tempDir, packOutput);

    // Extract tarball using tar package (cross-platform)
    await tar.x({
      file: tarballPath,
      cwd: tempDir,
    });
  }, 30000); // 30 second timeout for downloading

  afterAll(() => {
    // Cleanup temp directory
    if (tempDir && fs.existsSync(tempDir)) {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  test("should be able to download published version", () => {
    if (!publishedVersion) {
      console.log("Skipping: No published version available");
      return;
    }

    expect(publishedVersion).toBeTruthy();
    expect(tempDir).toBeTruthy();
    expect(fs.existsSync(path.join(tempDir, "package"))).toBe(true);
  });

  test("keeps public declarations free of expanded Zod schema graphs", () => {
    const declarationRoot = path.join(__dirname, "..", "..");
    const publicDeclarationPaths = [
      ...new Set(ENTRYPOINTS.map(({ typesPath }) => typesPath)),
    ];

    for (const declarationTypesPath of publicDeclarationPaths) {
      const declarationPath = path.join(declarationRoot, declarationTypesPath);
      if (!fs.existsSync(declarationPath)) {
        continue;
      }
      const declaration = fs.readFileSync(declarationPath, "utf8");

      expect(declaration).not.toMatch(/z\.infer<typeof/);
      expect(declaration).not.toMatch(
        /^declare const [\w$]+: z\.Zod(?:Object|Union|Intersection|DiscriminatedUnion|Record)</m,
      );
    }

    const mainDeclaration = fs.readFileSync(
      path.join(declarationRoot, "dist/node/index.d.ts"),
      "utf8",
    );
    for (const schemaName of [
      "AttachmentReference",
      "braintrustStreamChunkSchema",
      "logs3OverflowUploadSchema",
      "promptContentsSchema",
      "promptDefinitionSchema",
      "promptDefinitionWithToolsSchema",
    ]) {
      expect(mainDeclaration).not.toMatch(
        new RegExp(`(?:declare|export) const ${schemaName}(?::|\\s*=)`),
      );
    }
  });

  test("keeps prompt implementation types out of declaration chunks", () => {
    const dist = path.join(__dirname, "..", "..", "dist");
    const declarations = fs
      .readdirSync(dist, { recursive: true })
      .filter((file) => /\.d\.(?:ts|mts)$/.test(String(file)))
      .map((file) => fs.readFileSync(path.join(dist, String(file)), "utf8"))
      .join("\n");

    expect(declarations).toContain("interface CompiledPromptParams");
    expect(declarations).not.toContain("_internalSerializeForCache");
    expect(declarations).not.toMatch(/generated_(?:plain_)?types/);
    expect(declarations).not.toMatch(
      /\b(?:FunctionDataType|AnyModelParamsType|PromptType)\b/,
    );
  });

  test("should not regress public API surface for all entrypoints", () => {
    if (!publishedVersion) {
      console.log("Skipping test: No published version available");
      return;
    }

    // Track any failures to report them all at once
    const failures: string[] = [];

    const currentRoot = path.join(__dirname, "../..");
    const publishedRoot = path.join(tempDir, "package");
    const baselineRoot = path.join(
      process.env.BASELINE_DIR || path.join(os.tmpdir(), "braintrust-baseline"),
      "js",
    );
    const publishedEntrypoints =
      getEntrypointsFromPackageExports(publishedRoot);
    const baselineEntrypoints = fs.existsSync(
      path.join(baselineRoot, "package.json"),
    )
      ? getEntrypointsFromPackageExports(baselineRoot)
      : [];

    // Share dependency parsing across entrypoints, keeping each version's types isolated.
    const compilerOptions = {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      skipLibCheck: true,
    };
    const declarationProgram = (root: string, entrypoints: Entrypoint[]) =>
      ts.createProgram(
        entrypoints.map(({ typesPath }) => path.join(root, typesPath)),
        compilerOptions,
      );
    const currentProgram = declarationProgram(currentRoot, ENTRYPOINTS);
    const publishedProgram = declarationProgram(
      publishedRoot,
      publishedEntrypoints,
    );
    const baselineProgram = declarationProgram(
      baselineRoot,
      baselineEntrypoints,
    );
    // Inspect runtime exports without executing the modules.
    const runtimeProgram = ts.createProgram(
      ENTRYPOINTS.map(({ runtimePath }) =>
        path.join(currentRoot, runtimePath),
      ).filter((file) => fs.existsSync(file)),
      { ...compilerOptions, allowJs: true },
    );

    for (const entrypoint of ENTRYPOINTS) {
      const published = publishedEntrypoints.find(
        ({ name }) => name === entrypoint.name,
      );
      if (!published) continue; // A new subpath has no previous contract to compare.
      const publishedTypesPath = path.join(publishedRoot, published.typesPath);
      const currentTypesPath = path.join(
        __dirname,
        "..",
        "..",
        entrypoint.typesPath,
      );

      // Check if both files exist
      if (!fs.existsSync(publishedTypesPath)) {
        throw new Error(
          `Published declarations are missing: ${publishedTypesPath}`,
        );
      }

      if (!fs.existsSync(currentTypesPath)) {
        throw new Error(
          `Current types not found: ${currentTypesPath}. Build the package first with: pnpm build`,
        );
      }

      // Extract exports from both versions
      const publishedExports = extractExportsFromDts(
        publishedProgram,
        publishedTypesPath,
      );
      const currentExports = extractExportsFromDts(
        currentProgram,
        currentTypesPath,
      );

      console.log(
        `${entrypoint.name}: Published exports: ${publishedExports.size}, Current exports: ${currentExports.size}`,
      );

      // Verify that current runtime exports match .d.ts declarations
      const currentMjsPath = path.join(
        __dirname,
        "../..",
        entrypoint.runtimePath,
      );
      if (fs.existsSync(currentMjsPath)) {
        const runtimeExports = extractRuntimeExports(
          runtimeProgram,
          currentMjsPath,
        );
        const runtimeErrors = verifyRuntimeMatchesTypes(
          currentExports,
          runtimeExports,
          entrypoint.name,
        );
        if (runtimeErrors.length > 0) {
          failures.push(
            `[${entrypoint.name}] Runtime exports don't match TypeScript declarations:\n` +
              runtimeErrors.map((e) => `  - ${e}`).join("\n"),
          );
        }
      }

      // Try to get main branch exports for baseline comparison
      const baseline = baselineEntrypoints.find(
        ({ name }) => name === entrypoint.name,
      );
      const mainExports = baseline
        ? extractExportsFromDts(
            baselineProgram,
            path.join(baselineRoot, baseline.typesPath),
          )
        : null;

      if (mainExports) {
        // Three-way comparison: compare both current and main against published
        const baselineComparison = compareExports(
          publishedExports,
          mainExports,
          entrypoint.typesPath,
        );
        const currentComparison = compareExports(
          publishedExports,
          currentExports,
          entrypoint.typesPath,
        );

        // Log additions in current
        if (currentComparison.added.length > 0) {
          console.log(
            `${entrypoint.name}: Added ${currentComparison.added.length} exports:`,
            currentComparison.added.map((e) => e.name).join(", "),
          );
        }

        // Build breaking changes objects
        const baselineBreaking: BreakingChanges = {
          removed: baselineComparison.removed,
          modified: baselineComparison.modified,
        };

        const currentBreaking: BreakingChanges = {
          removed: currentComparison.removed,
          modified: currentComparison.modified,
        };

        // Find NEW breaking changes (not in baseline)
        // Also pass exports so we can check normalized signatures even if not in modified list
        const newBreaking = findNewBreakingChanges(
          baselineBreaking,
          currentBreaking,
          mainExports,
          currentExports,
        );

        // Log baseline info (informational only)
        if (
          baselineBreaking.removed.length > 0 ||
          baselineBreaking.modified.length > 0
        ) {
          console.log(
            `${entrypoint.name}: Main branch has ${baselineBreaking.removed.length} removed + ${baselineBreaking.modified.length} modified exports vs published (baseline)`,
          );
        }

        // Only fail if PR introduces NEW breaking changes beyond baseline
        if (
          (newBreaking.removed.length > 0 || newBreaking.modified.length > 0) &&
          versionBumpType !== "major"
        ) {
          const errors: string[] = [];

          if (newBreaking.removed.length > 0) {
            errors.push(
              `NEW removed exports (${newBreaking.removed.length}):\n` +
                newBreaking.removed
                  .map((e) => `  - ${e.name} (${e.kind})`)
                  .join("\n"),
            );
          }

          if (newBreaking.modified.length > 0) {
            errors.push(
              `NEW modified exports (${newBreaking.modified.length}):\n` +
                newBreaking.modified
                  .map((m) => {
                    const beforeNorm = normalizeTypeReference(
                      m.before.replace(/\s+/g, " ").trim(),
                    );
                    const afterNorm = normalizeTypeReference(
                      m.after.replace(/\s+/g, " ").trim(),
                    );

                    if (beforeNorm === afterNorm) {
                      return `  - ${m.name} (${m.kind})\n    Note: Signatures appear identical after normalization`;
                    }

                    return `  - ${m.name} (${m.kind})\n    ${findDifference(beforeNorm, afterNorm)}`;
                  })
                  .join("\n"),
            );
          }

          failures.push(
            `[${entrypoint.name}] Your PR introduces NEW breaking changes (beyond what's in main):\n` +
              errors.join("\n\n"),
          );
        }

        // For major version bumps, log but don't fail
        if (
          versionBumpType === "major" &&
          (newBreaking.removed.length > 0 || newBreaking.modified.length > 0)
        ) {
          console.log(
            `${entrypoint.name}: New breaking changes detected (allowed for major version)`,
          );
        }
      } else {
        // Fallback: direct comparison if main branch not available
        console.log(
          `${entrypoint.name}: Could not read main branch, using direct comparison`,
        );

        const comparison = compareExports(
          publishedExports,
          currentExports,
          entrypoint.typesPath,
        );

        // Log additions
        if (comparison.added.length > 0) {
          console.log(
            `${entrypoint.name}: Added ${comparison.added.length} exports:`,
            comparison.added.map((e) => e.name).join(", "),
          );
        }

        // Check for breaking changes
        const hasBreakingChanges =
          comparison.removed.length > 0 || comparison.modified.length > 0;

        if (hasBreakingChanges && versionBumpType !== "major") {
          const errors: string[] = [];

          if (comparison.removed.length > 0) {
            errors.push(
              `Removed exports (${comparison.removed.length}):\n` +
                comparison.removed
                  .map((e) => `  - ${e.name} (${e.kind})`)
                  .join("\n"),
            );
          }

          if (comparison.modified.length > 0) {
            errors.push(
              `Modified exports (${comparison.modified.length}):\n` +
                comparison.modified
                  .map((m) => {
                    const beforeNorm = normalizeTypeReference(
                      m.before.replace(/\s+/g, " ").trim(),
                    );
                    const afterNorm = normalizeTypeReference(
                      m.after.replace(/\s+/g, " ").trim(),
                    );

                    if (beforeNorm === afterNorm) {
                      return `  - ${m.name} (${m.kind})\n    Note: Signatures appear identical after normalization`;
                    }

                    return `  - ${m.name} (${m.kind})\n    ${findDifference(beforeNorm, afterNorm)}`;
                  })
                  .join("\n"),
            );
          }

          failures.push(
            `[${entrypoint.name}] Breaking changes detected, but version bump is only ${versionBumpType}:\n` +
              errors.join("\n\n"),
          );
        }

        // For major version bumps, log but don't fail
        if (versionBumpType === "major" && hasBreakingChanges) {
          console.log(
            `${entrypoint.name}: Breaking changes detected (allowed for major version)`,
          );
        }
      }
    }

    // If there were any failures, throw them all at once
    if (failures.length > 0) {
      throw new Error(
        `Breaking changes detected in ${failures.length} entrypoint(s):\n\n` +
          failures.join("\n\n") +
          `\n\nFor a ${versionBumpType} version bump, only additions are allowed, not removals or modifications.\n` +
          `Either:\n` +
          `  1. Bump to a major version if these breaking changes are intentional\n` +
          `  2. Restore the removed/modified APIs to maintain backward compatibility`,
      );
    }
  }, 30000);
});

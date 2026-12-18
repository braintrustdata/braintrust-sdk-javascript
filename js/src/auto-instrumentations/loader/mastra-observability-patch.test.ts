import { describe, expect, it } from "vite-plus/test";
import { runInNewContext } from "node:vm";
import {
  classifyMastraTarget,
  patchMastraSource,
} from "./mastra-observability-patch";
import { applySpecialCasePatch } from "./special-case-patches";

describe("classifyMastraTarget", () => {
  it("identifies @mastra/core main and submodule entries", () => {
    expect(classifyMastraTarget("@mastra/core", "dist/index.js")).toBe("core");
    expect(classifyMastraTarget("@mastra/core", "dist/index.cjs")).toBe("core");
    expect(classifyMastraTarget("@mastra/core", "dist/mastra/index.js")).toBe(
      "core",
    );
    expect(classifyMastraTarget("@mastra/core", "dist/mastra/index.cjs")).toBe(
      "core",
    );
  });

  it("identifies @mastra/observability entry", () => {
    expect(classifyMastraTarget("@mastra/observability", "dist/index.js")).toBe(
      "observability",
    );
    expect(
      classifyMastraTarget("@mastra/observability", "dist/index.cjs"),
    ).toBe("observability");
  });

  it("returns null for unrelated paths", () => {
    expect(
      classifyMastraTarget("@mastra/core", "dist/agent/index.js"),
    ).toBeNull();
    expect(
      classifyMastraTarget("@mastra/core", "dist/chunk-XYZ.js"),
    ).toBeNull();
    expect(classifyMastraTarget("openai", "dist/index.js")).toBeNull();
  });
});

describe("patchMastraSource — @mastra/core ESM entry", () => {
  it("rewrites a thin re-export into a Proxy-wrapped class", () => {
    const original = `export { Mastra } from './chunk-PLCLLPJL.js';\n`;
    const patched = patchMastraSource(original, "core", "esm");

    // The rewritten source must import the original class from the same chunk
    expect(patched).toContain(
      `import { Mastra as __braintrustOrigMastra } from "./chunk-PLCLLPJL.js"`,
    );
    // It must wrap in a Proxy with a `construct` trap
    expect(patched).toContain("new Proxy(__braintrustOrigMastra,");
    expect(patched).toContain("construct(target, args, newTarget)");
    // It must re-export `Mastra` so consumers' bindings are unchanged
    expect(patched).toContain("export { Mastra }");
    // It must pull Observability via createRequire so it resolves from the
    // user's node_modules tree (not our SDK's)
    expect(patched).toContain("createRequire");
    expect(patched).toContain(`__braintrustRequire("@mastra/observability")`);
  });

  it("returns the original source when the re-export shape doesn't match", () => {
    const original = `// arbitrary code that doesn't re-export Mastra\n`;
    const patched = patchMastraSource(original, "core", "esm");
    expect(patched).toBe(original);
  });

  it("preserves the exact chunk path Mastra references", () => {
    const original = `export { Mastra } from '../chunk-DIFFERENT.js';\n`;
    const patched = patchMastraSource(original, "core", "esm");
    expect(patched).toContain("../chunk-DIFFERENT.js");
  });

  it("imports the aliased class exported by Mastra 1.81", async () => {
    const chunk = `data:text/javascript,${encodeURIComponent(
      "export class t { constructor(options) { this.options = options; } }",
    )}`;
    const original = `export { t as Mastra } from "${chunk}";`;
    const patched = patchMastraSource(original, "core", "esm");

    expect(patched).toContain("new Proxy(__braintrustOrigMastra,");
    const { Mastra } = await import(
      `data:text/javascript,${encodeURIComponent(patched)}`
    );
    const options = { observability: {} };
    expect(new Mastra(options).options).toBe(options);
  });
});

describe("patchMastraSource — @mastra/core CJS entry", () => {
  it("uses the CommonJS wrapper for a .js entry with an import example", () => {
    const source = `// import { Mastra } from "@mastra/core";
      const chunk = require("./chunk-XYZ.cjs");
      exports.Mastra = chunk.Mastra;`;
    const patched = patchMastraSource(source, "core", "unknown");
    expect(patched).toContain(
      'const __braintrustChunk = require("./chunk-XYZ.cjs")',
    );
  });

  it("wraps the named chunk exported by Mastra 1.81", () => {
    const original = `Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
const require_mastra = require("./mastra-HWojjf5a.cjs");
exports.Mastra = require_mastra.Mastra;`;
    const patched = patchMastraSource(original, "core", "cjs");
    class Mastra {
      constructor(public options: { observability?: unknown }) {}
    }
    class Observability {}
    const exports = {} as { Mastra: typeof Mastra };
    runInNewContext(patched, {
      exports,
      require: (name: string) => {
        if (name === "./mastra-HWojjf5a.cjs") return { Mastra };
        if (name === "@mastra/observability") return { Observability };
        throw new Error(`Unexpected import: ${name}`);
      },
    });

    const options = {};
    const instance = new exports.Mastra(options);
    expect(instance).toBeInstanceOf(Mastra);
    expect(instance.options.observability).toBeInstanceOf(Observability);
    expect(options).toEqual({});
  });

  it("rewrites the require + defineProperty shape into a Proxy", () => {
    const original = `'use strict';
var chunkVOP4TUHG_cjs = require('./chunk-VOP4TUHG.cjs');
Object.defineProperty(exports, "Mastra", {
  enumerable: true,
  get: function () { return chunkVOP4TUHG_cjs.Mastra; }
});
`;
    const patched = patchMastraSource(original, "core", "cjs");

    expect(patched).toContain(`require("./chunk-VOP4TUHG.cjs")`);
    expect(patched).toContain(`require("@mastra/observability")`);
    expect(patched).toContain("__braintrustChunk.Mastra");
    expect(patched).toContain("new Proxy(");
    expect(patched).toContain(`Object.defineProperty(exports, "Mastra"`);
  });
});

describe("patchMastraSource — @mastra/observability entry", () => {
  it("appends a Proxy wrap, leaving the original source intact above", () => {
    const original = `var Observability = class extends MastraBase {};\nexport { Observability };\n`;
    const patched = patchMastraSource(original, "observability", "esm");

    // Original source still starts the file
    expect(patched.startsWith(original)).toBe(true);
    // Append wraps the Observability binding via Proxy
    expect(patched).toContain("function __braintrustWrapObservability");
    expect(patched).toContain(
      `if (typeof Observability === "undefined") return`,
    );
    expect(patched).toContain("new Proxy(__OriginalObservability");
    expect(patched).toContain("factory()");
    expect(patched).toContain("__braintrustWrapped");
  });

  it("doesn't depend on chunk path extraction for observability", () => {
    // The Observability entry is one big inline file, not a re-export.
    // patchMastraSource should still produce a valid append even when no
    // chunk-shaped pattern is present in the source.
    const original = `// big inline bundle\nvar Observability = class {};\nexport { Observability };\n`;
    const patched = patchMastraSource(original, "observability", "esm");
    expect(patched).not.toBe(original);
    expect(patched.length).toBeGreaterThan(original.length);
  });
});

describe("browser special-case patches", () => {
  it("keeps the OpenAI response-body patch enabled", () => {
    const original = "export class APIPromise {}";
    const patched = applySpecialCasePatch({
      packageName: "openai",
      modulePath: "dist/core/api-promise.mjs",
      source: original,
      format: "esm",
      browser: true,
    });

    expect(patched).not.toBeNull();
    expect(patched).not.toBe(original);
    expect(patched).toContain(original);
  });

  it("skips Node-specific Mastra patches", () => {
    expect(
      applySpecialCasePatch({
        packageName: "@mastra/core",
        modulePath: "dist/index.js",
        source: `export { Mastra } from "./chunk.js";`,
        format: "esm",
        browser: true,
      }),
    ).toBeNull();
  });
});

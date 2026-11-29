import Mustache from "mustache";

export function lintTemplate(
  template: string,
  context: Record<string, unknown>,
): void {
  for (const [, name] of getMustacheVars(template)) {
    if (name === ".") continue;
    let value: unknown = context;
    for (const key of name.split(".")) {
      value = value == null ? undefined : Reflect.get(Object(value), key);
    }
    if (value === undefined) {
      throw new Error(`Variable '${name}' does not exist.`);
    }
  }
}

function getMustacheVars(prompt: string) {
  try {
    return Mustache.parse(prompt).filter(
      (span) => span[0] === "name" || span[0] === "&",
    );
  } catch {
    return [];
  }
}

import { isObject } from "../../../util/index";

export function pickExtractionProperties(
  value: unknown,
  keys: readonly string[],
): Record<string, unknown> {
  if (!isObject(value)) return {};
  return Object.fromEntries(
    keys
      .filter((key) => Object.hasOwn(value, key) && value[key] !== undefined)
      .map((key) => [key, value[key]]),
  );
}

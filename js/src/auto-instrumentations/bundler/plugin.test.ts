import { createRequire } from "node:module";
import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vite-plus/test";
import { unplugin } from "./plugin";

const require = createRequire(import.meta.url);

describe("bundler instrumentation plugin", () => {
  const rawPlugin = unplugin.raw({}, { framework: "vite" });
  const plugin = Array.isArray(rawPlugin) ? rawPlugin[0] : rawPlugin;
  const transform = plugin.transform as (
    code: string,
    id: string,
  ) => Promise<{ code: string } | null> | { code: string } | null;

  it("matches dependency paths with Vite cache queries", async () => {
    const result = await transform(
      "export async function generateText() { return 1; }",
      `${require.resolve("ai")}?v=01234567`,
    );

    expect(result?.code).toContain("orchestrion:ai:generateText");
  });

  it.each([
    '/** @example import { createReadStream } from "fs"; */',
    'const example = "export default 1";',
    'const load = () => import ("fs");',
  ])("keeps .js files in CommonJS mode with %s", async (preamble) => {
    const result = await transform(
      `"use strict";
      ${preamble}
      async function generateText() { return 1; }
      exports.generateText = generateText;`,
      require.resolve("ai"),
    );

    expect(result?.code).toContain("orchestrion:ai:generateText");
    const exports = {};
    const load = vi.fn();
    runInNewContext(result!.code, { exports, require: load });
    expect(load).toHaveBeenCalledExactlyOnceWith("braintrust/auto");
    expect(exports).toHaveProperty("generateText", expect.any(Function));
  });

  it("recognizes compact ESM exports in .js files", async () => {
    const result = await transform(
      "async function generateText() { return 1; } export{generateText};",
      require.resolve("ai"),
    );

    expect(result?.code).toContain('import "braintrust/auto";');
    expect(result?.code).toContain("orchestrion:ai:generateText");
  });
});

import { describe } from "vite-plus/test";
import {
  prepareScenarioDir,
  readInstalledPackageVersion,
  resolveScenarioDir,
} from "../../helpers/scenario-harness";
import { defineCloudflareAgentsAssertions } from "./assertions";

const originalScenarioDir = resolveScenarioDir(import.meta.url);
const scenarioDir = await prepareScenarioDir({
  scenarioDir: originalScenarioDir,
});
const TIMEOUT_MS = 240_000;
const scenarios = await Promise.all(
  [
    {
      dependencyName: "agents-v0-17",
      label: "v0.17 pinned",
      variantKey: "cloudflare-agents-v0-17",
    },
    {
      dependencyName: "agents-v0-17-latest",
      label: "v0.17 latest",
      variantKey: "cloudflare-agents-v0-17-latest",
    },
    {
      dependencyName: "agents-v0-32",
      label: "v0.32 pinned",
      variantKey: "cloudflare-agents-v0-32",
    },
    {
      dependencyName: "agents-v0-32-latest",
      label: "v0.32 latest",
      variantKey: "cloudflare-agents-v0-32-latest",
    },
    {
      dependencyName: "agents-v0-33",
      label: "v0.33 pinned",
      variantKey: "cloudflare-agents-v0-33",
    },
    {
      dependencyName: "agents-v0-33-latest",
      label: "v0.33 latest",
      variantKey: "cloudflare-agents-v0-33-latest",
    },
    {
      dependencyName: "agents-v0-34",
      label: "v0.34 pinned",
      variantKey: "cloudflare-agents-v0-34",
    },
    {
      dependencyName: "agents-v0-34-latest",
      label: "v0.34 latest",
      variantKey: "cloudflare-agents-v0-34-latest",
    },
    {
      dependencyName: "agents-v0-35",
      label: "v0.35 pinned",
      variantKey: "cloudflare-agents-v0-35",
    },
    {
      dependencyName: "agents-v0-35-latest",
      label: "v0.35 latest",
      variantKey: "cloudflare-agents-v0-35-latest",
    },
    {
      dependencyName: "agents-v0-36",
      label: "v0.36 pinned",
      variantKey: "cloudflare-agents-v0-36",
    },
    {
      dependencyName: "agents-v0-36-latest",
      label: "v0.36 latest",
      variantKey: "cloudflare-agents-v0-36-latest",
    },
    {
      dependencyName: "agents-v0-37",
      label: "v0.37 pinned",
      variantKey: "cloudflare-agents-v0-37",
    },
    {
      dependencyName: "agents-v0-37-latest",
      label: "v0.37 latest",
      variantKey: "cloudflare-agents-v0-37-latest",
    },
    {
      dependencyName: "agents-v0-38",
      label: "v0.38 pinned",
      variantKey: "cloudflare-agents-v0-38",
    },
    {
      dependencyName: "agents-v0-38-latest",
      label: "v0.38 latest",
      variantKey: "cloudflare-agents-v0-38-latest",
    },
  ].map(async (scenario) => ({
    ...scenario,
    version: await readInstalledPackageVersion(
      scenarioDir,
      scenario.dependencyName,
    ),
  })),
);

describe.concurrent("Cloudflare Agents versions", () => {
  for (const scenario of scenarios) {
    describe(
      `${scenario.label} (${scenario.version})`,
      { concurrent: false },
      () => {
        for (const mode of ["wrapped", "auto"] as const) {
          defineCloudflareAgentsAssertions({
            name: `${mode} instrumentation`,
            runScenario: async ({ runScenarioDir }) => {
              await runScenarioDir({
                entry: "scenario.ts",
                env: {
                  CLOUDFLARE_AGENTS_INSTRUMENTATION_MODE: mode,
                  CLOUDFLARE_AGENTS_PACKAGE_NAME: scenario.dependencyName,
                },
                runContext: {
                  cassette: false,
                  variantKey: scenario.variantKey,
                },
                scenarioDir,
                timeoutMs: TIMEOUT_MS,
              });
            },
            snapshotName: `${scenario.variantKey}-${mode}`,
            testFileUrl: import.meta.url,
            timeoutMs: TIMEOUT_MS,
          });
        }
      },
    );
  }
});

---
name: e2e-tests
description: Write, run, and debug end-to-end tests for the Braintrust SDK. Use when asked to add an e2e test, create a scenario, write an e2e scenario, add e2e coverage, debug e2e test, fix e2e snapshot, or any task involving the e2e/ directory.
---

# E2E Tests

E2E tests run SDK scenarios in subprocesses against a mock Braintrust server. Prefer extending the closest existing scenario (its runner, assertions, and version matrix) over inventing a new pattern; create a new scenario directory only when no existing scenario fits.

The goal for provider e2e tests is always to exercise actual models with real, valid input data, either live during recording or through cassettes populated with actual model responses. The mock Braintrust server captures telemetry; provider behavior should come from the real provider.

Useful references:

- `e2e/README.md`
- Closest `e2e/scenarios/<name>/scenario.test.ts`
- Relevant shared helper in `e2e/helpers/`
- Relevant `assertions.ts` file when the scenario family already factors shared checks that way

## Commands

Run e2e tests from the repo root through the workspace scripts, which CI also uses:

```bash
pnpm run test:e2e                            # all scenarios, cassette replay
pnpm run test:e2e -- <scenario-name>         # one or more scenarios by directory name
pnpm run test:e2e:update -- <scenario-name>  # update snapshots without re-recording cassettes
pnpm run test:e2e:record -- <scenario-name>  # re-record provider cassettes and update snapshots
```

Narrower Vitest filters are rarely needed; use them when debugging one specific failure.

## Cassettes

Cassettes mock provider HTTP responses (OpenAI, Anthropic, ...) so external-provider scenarios replay in CI without provider keys. The harness starts a local `test-cassettes` cassette server and points provider SDK base URL env vars at that server, so subprocesses and SDK-launched binaries are covered too. WebSocket connections on the same routes are recorded as ordered client and server messages; replay sends each recorded server message after the client has sent the messages that came before it.

- Record cassettes by calling actual provider models through the real SDK. Do not hand-author model responses, embedding vectors, or usage data, or replace the provider with a synthetic HTTP server or fetch stub to make an e2e scenario pass. Synthetic responses belong in focused unit tests and do not satisfy provider e2e coverage.
- Use real, valid inputs that the model can process. Multimodal scenarios need decodable images, audio, video, and documents; arbitrary bytes labeled with a media MIME type do not qualify.
- If recording is blocked by missing credentials, model access, or provider availability, report the blocker and the remaining recording work. Do not fabricate cassette data or silently substitute synthetic provider responses.
- External-provider tests thread `runContext: { variantKey: "...", originalScenarioDir }` into `runScenarioDir`/`runNodeScenarioDir`. Cassettes live at `e2e/scenarios/<name>/__cassettes__/<variantKey>.cassette.json` (parallel to `__snapshots__/`). In normal replay mode, missing cassette entries fail loudly instead of skipping or falling back to live providers; in `record` / `record-missing` mode they run so new cassettes can be authored. Only set `runContext.cassette` explicitly for unusual cases, such as `cassette: false` on a non-provider mode inside an otherwise provider-backed scenario.
- To re-record after changing a scenario:

  ```bash
  ANTHROPIC_API_KEY=... OPENAI_API_KEY=... \
    pnpm run test:e2e:record -- <scenario-name>
  ```

  Then run `pnpm run test:e2e -- <scenario-name>` (replay is the default mode) to confirm the cassette is sufficient.

- Volatile fields in request bodies (e.g. AI-SDK `experimental_generateMessageId`) need a per-scenario filter. Add or update `<scenario-dir>/cassette-filter.mjs` with a named `filter` export. The cassette server loads that filter through `withScenarioHarness(...)`.
- Before committing a recorded cassette, inspect it for leaked API keys, since cassettes are committed to this public repository. The recorder redacts common patterns (`paranoid` preset), but confirm that no real keys appear in request headers, response bodies, or any URL query parameters. If a key slips through, remove the cassette, add a custom `redact` rule, and re-record.

## Preferred Patterns

- Keep the expensive setup at module scope with `prepareScenarioDir({ scenarioDir: resolveScenarioDir(import.meta.url) })`. It copies the scenario into an isolated temp directory and installs any scenario-local dependencies before the test bodies run. Only call `installScenarioDependencies(...)` directly when you are testing installer behavior or need a nonstandard setup.
- Run every scenario test through `withScenarioHarness(...)`, with the runner that matches the real entrypoint: `runScenarioDir()` for default `tsx`-driven TypeScript scenarios, `runNodeScenarioDir()` for plain Node entrypoints and hook coverage, and `runDenoScenarioDir()` for nested Deno runners.
- Keep reusable logic in `e2e/helpers/`. Keep one-off fixtures and scenario-specific files inside the scenario directory.
- Snapshot stable contracts, not raw noise. Use `normalizeForSnapshot(...)` before inline snapshots and `formatJsonFileSnapshot(...)` plus file snapshots for larger payloads or version matrices.
- For span-tree snapshots, use `matchSpanTreeSnapshot(...)`. It writes and asserts the paired `.span-tree.json` (structural contract) and `.span-tree.txt` (ASCII tree for review) files from the same normalized span tree, so update both through the e2e update/record commands.
- For tracing-instrumentation span-tree snapshots, capture `input`, `output`, `metadata`, `context`, `error`, and `metrics`. Normalize volatile values within these fields, but do not omit a field or selectively filter its semantic contents to reduce snapshot size or noise; the snapshot is how reviewers see what the instrumentation logs.
- When a scenario family already has `assertions.ts`, keep version- or provider-specific test setup in `scenario.test.ts` and reuse the shared assertions file.
- Keep the CI e2e summary up to date. If a scenario version matrix or `variantKey` changes, update `e2e/config/pr-comment-scenarios.json` in the same change and follow the established pattern used by other versioned scenarios: one summary row per version, not separate wrapped/auto rows unless that pattern already exists for the scenario family.
- Do not add tests directly asserting on the auto instrumentation configs.

## Scenario Patterns

- SDK primitive scenarios: use `scenario.ts` with normal SDK calls and assert on `testRunEvents()`. See `trace-primitives-basic`.
- Wrapper scenarios: use `events()` rather than `testRunEvents()`, find the root span first, and scope payload snapshots with `payloadRowsForRootSpan(...)`. Pair span and payload snapshots when the wrapper emits merged log rows.
- Provider instrumentation scenarios often split setup and shared assertions. See `e2e/scenarios/anthropic-instrumentation/assertions.ts`, `e2e/scenarios/google-genai-instrumentation/assertions.ts`, and similar directories before creating a new pattern.
- Version matrix scenarios: put shared logic in `scenario.impl.*` or shared assertion helpers, then loop over versions from aliases or helper-generated scenario lists. Do not duplicate the same assertions per version by hand.
- Test runner integration scenarios (deno, vitest, jest, ...): keep the outer e2e suite in `scenario.test.ts`, the spawned entry in `scenario.ts`, and nested test files in names like `runner.case.ts`. Do not name nested runner files `*.test.ts`, because the outer e2e config would run them directly.

## Scenario-Local Dependencies

- Only add a scenario-local `package.json` for truly scenario-specific external dependencies.
- Workspace packages belong in `e2e/package.json` as `workspace:^`, not in scenario manifests; the scenario installer does not support `workspace:` specs.
- If a scenario manifest exists, commit its lockfile.

Generate the lockfile with:

```bash
pnpm install --dir e2e/scenarios/<name> --ignore-workspace --lockfile-only --strict-peer-dependencies=false
```

## Debugging

- Flaky snapshot: normalize the changing field instead of snapshotting around it.
- Request-flow assertions: grab `requestCursor()` before running the scenario, then inspect `requestsAfter(...)`.
- If the scenario is external-provider backed, first confirm it has a cassette or run in `BRAINTRUST_E2E_CASSETTE_MODE=record` with the required provider env var set.
- Deno/browser scenarios may intentionally differ from Node. Assert the real runtime contract instead of copying Node expectations blindly.

# braintrust

## 4.4.0

### Minor Changes

- feat: Bump support for ai sdk (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2980)

### Patch Changes

- fix(ai-sdk): Fix missing streaming metrics, duplicate model spans and suspended Harness turns (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2952)
- fix(bundler): Fix CommonJS module detection during auto-instrumentation (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2961)
- fix(openai): Avoid duplicate response spans and token usage (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2950)
- feat(mcp): record the HTTP User-Agent on server spans (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2978)

## 4.3.0

### Minor Changes

- feat: Bump support for cloudflare think (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2940)
- feat: Bump support for livekit (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2939)
- feat: Bump support for cloudflare agents (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2938)
- feat: Add `review` and `viewer` props to custom trace and dataset views Thanks @tara-nagar! (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2919)

### Patch Changes

- fix(sdk): Align audio metered duration for Mistral, OpenAI, and Deepgram Thanks @devin-ai-integration! (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2926)
- fix(github-copilot): Capture missing model replies (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2944)
- fix(cohere): Prevent duplicate spans in Cohere v7 (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2947)
- fix(flue): Allow backend pricing when Flue reports zero cost (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2943)
- fix(genkit): Resolve provider and model names for cost estimates (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2945)
- fix(huggingface): Trace calls through ES module namespaces (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2946)
- fix(openai-agents): Keep tool calls in the parent trace and fix span durations (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2948)
- fix(google-genai): Record the provider on generation spans (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2949)
- fix(sdk): Keep `Readonly` internal to init functions (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2928)
- fix(livekit): Capture speech audio and time to first audio (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2953)
- fix(sdk): Restore remote evals with `bt eval --dev` (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2956)
- perf: skip the JSON reviver for ordinary span snapshots (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2942)

## 4.2.0

### Minor Changes

- feat: Bump support for vitest evals (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2911)
- feat(sdk): Trace TanStack AI calls (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2916)
- feat: Generate UUIDv7 root span IDs so traces sort by creation time Thanks @brain-eugenevignanker! (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2909)

## 4.1.0

### Minor Changes

- feat(ai-sdk): Trace extraction calls (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2883)
- feat(audio): align audio integrations with audio trace schema 3.2.0 (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2877)
- feat: Bump support for ai sdk code mode (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2900)
- feat: Bump support for ai sdk harness (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2906)
- feat: Bump support for claude agent sdk (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2891)
- feat: Bump support for cloudflare agents (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2904)
- feat: Bump support for cloudflare ai chat (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2905)
- feat: Bump support for livekit (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2874)
- feat: Bump support for mistral (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2901)
- feat(livekit): identify provider clients through adapter constructors Thanks @delner! (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2810)
- fix(livekit): align cascade traces and audio capture with the audio schema Thanks @delner! (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2811)
- feat(ai-sdk): Trace AI SDK 7.1 operations (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2902)

### Patch Changes

- fix(sdk): Correct trace metrics and release stream locks on read errors (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2903)
- fix(sdk): Honor `onFlushError` during initialization (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2889)
- fix(instrumentation): respect voice capture and redaction across provider calls Thanks @delner! (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2808)
- refactor(livekit): share public event and invocation hooks Thanks @delner! (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2809)
- fix(mcp): emit rpc.status_code instead of rpc.response.status_code Thanks @devin-ai-integration! (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2892)
- feat: Bump support for mistral (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2890)
- fix(logger): Omit API keys from login mismatch errors Thanks @devin-ai-integration! (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2907)

## 4.0.0

See the [v4 migration guide](https://github.com/braintrustdata/braintrust-sdk-javascript/blob/main/docs/migration-v3-to-v4.md) for upgrade instructions.

### Major Changes

- feat(v4)!: Add Node Engine to package json (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2378)
- build(sdk)!: Migrate to Vite+ and tree-shakeable ESM (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2626)
- feat!: Add `BRAINTRUST_AUTO_CAPTURE_ATTACHMENTS` env var option and `autoCaptureAttachments` logger option for all integrations (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2519)
- ref!: Reduce API to a minimum that makes sense (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2429)
- ref(ai-sdk)!: Remove AI SDK v3 support (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2474)
- ref(eve)!: Bump minimum eve version to `0.34.0` (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2385)
- ref(v4)!: Remove flue pre-v1 support (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2380)
- ref!: Remove `asyncFlush` option (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2409)
- ref(v4)!: Remove JS Braintrust CLI (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2377)
- ref!: Remove packaged `bt` binary from `braintrust` package (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2520)
- ref!: Remove plugins as part of public API (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2386)
- ref!: Remove Zod derived types from public SDK declarations (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2404)
- refactor(sdk)!: Rename automatic attachment capture options (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2636)
- ref!: Simplify Eval type definitions (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2516)
- ref!: Don't make generated types part of public api (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2517)

### Minor Changes

- feat: Add deepgram instrumentation (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2788)
- feat: Add fal instrumenation (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2778)
- feat: Add AI SDK generate speech and transcribe instrumentation (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2784)
- feat: Bump support for ai sdk harness (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2833)
- feat: Bump support for ai sdk v7 (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2832)
- feat: Bump support for cloudflare agents (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2760)
- feat: Bump support for cloudflare think (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2835)
- feat: Bump support for github copilot (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2775)
- feat: Bump support for livekit (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2797)
- feat: Bump support for cloudflare agents (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2834)
- feat(google-genai): Trace decision calls (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2774)
- feat(langchain): Add tool definition capture control (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2800)
- feat(livekit): trace end-of-utterance waits Thanks @delner! (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2806)
- feat(mastra): Route traces by logger (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2838)
- feat: Add Mistral audio and OCR instrumentation (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2782)
- feat: Support eve v1 (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2777)
- feat(sdk): Add trace-aware scorers (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2839)
- feat(groq): Trace batch requests (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2827)

### Patch Changes

- fix(instrumentation): Initialize tracing automatically in bundles (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2630)
- refactor(otel)!: Decouple from OpenTelemetry SDK versions (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2765)
- fix(logger): Keep automatic attachment uploads enabled after a failure (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2837)
- fix(tracing): Wait for promises from other JavaScript contexts (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2850)
- fix(genkit): Record cached and reasoning tokens under the canonical prompt_cached_tokens and completion_reasoning_tokens metric names Thanks @pcbeingused333! (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2813)
- fix(langchain): Record tool and agent action spans with the tool span type (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2779)
- fix: record prompt audio tokens for livekit realtime and openai agents Thanks @devin-ai-integration! (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2828)
- feat(livekit): emit completion_audio_tokens for realtime model spans Thanks @devin-ai-integration! (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2830)
- fix(openai-agents): Record reasoning tokens as metric Thanks @dylanpulver! (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2805)
- feat: emit prompt_cached_audio_tokens in sdk integrations Thanks @devin-ai-integration! (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2829)
- fix: serialize span-cache disk flushes so each queued record is written once and waiting for pending writes covers the whole drain. Thanks @sivadheeraj5356! (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2767)
- fix: Don't crash the process when the span cache can't write its temp file during an eval Thanks @gshost1! (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2804)

## 3.44.0

### Minor Changes

- feat: Bump support for eve (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2749)
- feat: Bump support for mastra (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2747)
- feat: Bump support for openai agents (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2746)
- feat: Bump support for openrouter sdk (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2759)
- feat(langchain): Add capture controls (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2763)
- feat: Support eve 1.0.0 (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2764)
- feat(instrumentation): Track service tiers (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2768)

### Patch Changes

- fix(ai-sdk): log AI SDK v7 inline file data as attachments (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2752)
- fix(deps): Upgrade minimatch from v10 to v11 (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2770)

## 3.43.0

### Minor Changes

- feat: Add `fastmcp` tracing (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2695)
- feat: Bump support for cloudflare agents (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2732)
- feat: Bump support for cloudflare ai chat (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2737)
- feat: Bump support for cloudflare think (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2739)
- feat: Bump support for cursor SDK (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2742)
- feat: Bump support for google adk (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2734)
- feat: Bump support for google genai (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2740)
- feat: Bump support for langgraph (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2736)
- feat: Bump support for mistral (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2735)
- feat(livekit): Trace LiveKit voice sessions with audio schema v3 Thanks @delner! (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2726)
- feat: Add `mcp-handler` tracing (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2696)

### Patch Changes

- feat: Bump support for ai sdk harness (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2738)
- deps: Bump support for anthropic SDK (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2733)
- feat: Bump support for langsmith (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2741)
- docs(functions): clarify where invoke metadata reaches code functions (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2731)
- fix(dev): honor max_concurrency from remote eval requests, capped by the evaluator's maxConcurrency Thanks @paultancre-bt! (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2730)
- fix(cursor): improve automatic and manual sdk tracing (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2698)
- fix: preserve UTF-8 in logged ReadableStream byte chunks Thanks @diadkoshmek! (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2701)
- fix(openai): align Decisions spans with Python SDK Thanks @ankrgyl! (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2723)
- fix(livekit): Respect LiveKit's PII and project redaction settings Thanks @delner! (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2724)

## 3.42.0

### Minor Changes

- feat(mcp): Capture MCP tool and prompt content by default (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2690)
- feat(mcp): trace server notifications and session metadata (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2692)

### Patch Changes

- fix(pi): align agent instrumentation with tracing spec (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2682)

## 3.41.0

### Minor Changes

- feat(mcp): Add MCP server tracing (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2679)
- feat(audio): Compressed voice recordings with `@braintrust/audio` Thanks @delner! (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2658)
- feat(livekit): Record caller and agent audio with explicit per-direction flags Thanks @delner! (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2656)

### Patch Changes

- fix(eve): Restore tool tracing on Eve 0.72+ (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2678)
- fix(google-genai): Keep the finish reason of a streamed response that has no content Thanks @pcbeingused333! (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2650)
- refactor(livekit): Record audio through shared audio pipeline Thanks @delner! (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2657)
- fix(livekit): Finish uploading recordings before `session.close()` resolves, so they are not lost when the job process exits Thanks @delner! (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2656)

## 3.40.0

### Minor Changes

- feat(workers-ai): Add Clef and Clairic tracing (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2654)
- feat(logger): batch log rows with a short flush delay Batch nearby log rows into fewer HTTP requests in long-lived Node processes. Rows wait up to 1s before flushing, so call `flush()` before shutting down on signals or `process.exit()`. Configure the delay with `BRAINTRUST_FLUSH_DELAY_MS`; serverless and other runtimes continue to flush immediately by default. (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2653)

### Patch Changes

- fix(ai-sdk): Log toModelOutput results for tools that define it When an AI SDK tool defines `toModelOutput`, its tool span and the parent span's tool results now log the value the model saw instead of the raw `execute` result. (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2652)
- fix(pi-coding-agent): preserve system prompts and tool declarations Capture system instructions and declared tool schemas from Pi 1.4 transcript messages, including section updates and tool additions and removals. Wrap refreshed tool executors from agent state and enable auto-instrumentation for Pi 1.x while preserving legacy context support. (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2673)
- fix(pi-coding-agent): avoid double-counting token usage and cost Keep token usage on child LLM spans instead of repeating it on AgentSession.prompt task spans, so trace rollups count each provider call once. (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2672)
- fix(instrumentation): Support TypeScript loaders (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2647)
- fix(livekit): Preserve native lifecycle spans (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2649)

## 3.39.0

### Minor Changes

- feat(ai-sdk): Add batch tracing (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2642)
- feat(logs): add application logging and console capture (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2639)
- feat(cloudflare-think): Support versions 0.13 through 0.20 (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2640)
- feat: Add instrumentation for LiveKit cascade mode Thanks @delner! (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2633)
- feat(ai-sdk): Trace code mode (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2637)

### Patch Changes

- fix(bedrock): Log text and usage for streamed InvokeModel calls to OpenAI models Thanks @pcbeingused333! (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2632)
- fix(pi-coding-agent,flue): Count cache reads and writes in prompt_tokens Thanks @theanecdote! (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2646)
- fix(openai,openrouter,huggingface): keep streamed tool calls apart when the provider omits index Thanks @pcbeingused333! (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2641)

## 3.38.0

### Minor Changes

- feat(typesafe): Capture image inputs (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2625)
- feat(ai-sdk): Trace decision calls and media (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2621)
- feat: support OpenTelemetry span customizers Thanks @realark! (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2615)
- feat(openai): Trace Decisions API calls (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2620)

### Patch Changes

- fix: Prevent conflicting queued logins from replacing active credentials (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2623)
- refactor(instrumentation): Separate API wrapping from tracing (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2575)
- fix: Ignore empty `BRAINTRUST_API_URL` and `BRAINTRUST_PROXY_URL` environment variables and use the organization URLs instead Thanks @raphaelfakhri! (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2600)
- fix: fail closed on span customizer errors without dropping records Thanks @realark! (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2614)
- fix(sdk): Restore tree shaking for browser and edge builds (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2622)

## 3.37.2

### Patch Changes

- fix: Make `@types/react` an optional peer dependency `braintrust` no longer installs React 18 types for every consumer. Projects that use `braintrust/custom-views` now type-check against their own `@types/react` (React 18 or newer), which fixes `ReactNode` type conflicts in React 19 projects. (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2596)

## 3.37.1

### Patch Changes

- fix(vite): support Vite 8 dependency optimization (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2582)

## 3.37.0

### Minor Changes

- feat(evals): Add cooperative cancellation via `signal` in task hooks When an eval hits its `timeout` or its `signal` aborts, it now stops scheduling new trials, aborts the new `signal` in the task hooks, and waits for in-flight tasks and scorers to settle before rejecting. Previously the eval rejected right away and left running tasks going in the background. Pass `hooks.signal` to the APIs your task calls (or check `signal.aborted`) to stop work early. (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2549)
- feat(workflow-eval): Add batch tasks and scorers (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2548)

### Patch Changes

- fix(eve): Support Eve 0.62+ and 0.70 (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2572)
- fix: Log output and token metrics for OpenAI Responses API streams that end with `response.incomplete` or `response.failed`, and log the error for `response.failed` Thanks @raphaelfakhri! (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2540)
- fix: Fix claude token usage stats (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2544)
- fix(eve): Nest turns under the caller's propagated trace context (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2574)

## 3.36.0

### Minor Changes

- feat: Support zod v4 schemas for eval parameters and function parameters (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2533)
- feat: Add `_createInProjectGroup` to logger options (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2558)
- feat: Expose helper types for pushing pre-processors (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2539)
- feat: Add `projectGroupName` to create projects inside a project group Thanks @elijah0528! (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2541)
- span customizer enhancements Thanks @realark! (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2536)

### Patch Changes

- fix: Add span provenance for temporal and openai agents sdk (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2518)
- fix: Ignore empty numeric environment variables such as `BRAINTRUST_NUM_RETRIES` and `BRAINTRUST_DEFAULT_BATCH_SIZE` instead of reading them as `0` Thanks @raphaelfakhri! (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2538)
- fix(flue): Stop resending span metadata on end rows (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2547)
- fix: Fix `reasoning_content` for openai compatible responses (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2524)
- fix: Preserve LangChain model attribution (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2537)
- perf: Cache project lookup (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2523)

## 3.35.0

### Minor Changes

- feat: Fix token metrics with AI SDK middleware (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2497)
- feat: Add instrumentation for openai multimodal APIs (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2434)
- feat: add span export hooks (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2489)

### Patch Changes

- feat(groq): Instrument groq audio APIs (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2473)
- feat: Instrument Google GenAI multimodal APIs (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2484)
- fix: Keep Pi Coding Agent tool spans current during execution so nested spans attach to the tool span. Thanks @btaaron! (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2499)
- fix: Capture provider managed tool calls and capture right provider when using Vercel AI gateway (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2507)
- fix: Fix dataset snapshots silently including deleted rows (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2512)

## 3.34.0

### Minor Changes

- feat: Add instrumentation for `@typesafe-ai/sdk` (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2493)
- feat: Add AI SDK instrumentation for typesafe ai jev (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2494)
- feat: Streamline SDK flushing (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2490)

### Patch Changes

- fix(js): Support Uint8Array and Buffer JSONL sources in OpenAI batch instrumentation Thanks @tyagiquamar! (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2479)
- fix(js): Support `/v1/embeddings` endpoint in OpenAI batch instrumentation Thanks @tyagiquamar! (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2478)

## 3.33.0

### Minor Changes

- feat: Add advanced filters to `Trace.getSpans()` (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2466)
- feat: Add utilities for custom views (push + preview) (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2191)
- feat: Add `@langchain/langgraph-sdk` instrumentation (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2441)
- feat: Instrument OpenAI agents api (`openai.beta.agents`) (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2471)
- feat: Turn batch evals API into API for evals deferred AI provider calls (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2433)

### Patch Changes

- fix(eve): Use `any` as return type to ensure eve version compat (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2470)
- fix: Bump e2e tested versions for HarnessAgent, bedrock and google adk and fix orchestrion query for harness agent (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2428)
- fix(cli): Don't externalize braintrust package on push Thanks @evanmkeith! (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2477)
- feat: Add instrumentation for google genai multimodal embeddings (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2442)
- fix: Prevent eval trial upsert collisions Thanks @paultancre-bt! (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2476)
- fix: Fix OTEL trace context propagation race Thanks @delner! (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2450)

## 3.32.0

### Minor Changes

- feat: Add instrumentation for synchronous elevenlabs SDK APIs (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2443)
- feat: Add instrumentation for `@google/generative-ai` (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2435)
- feat: Support input audio content in prompt templates Thanks @knjiang! (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2451)

## 3.31.0

### Minor Changes

- feat: Allow nameless scorer results (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2444)

### Patch Changes

- feat: Track tool ids for ai SDK v6 (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2447)
- fix: Fix Langchain anthropic token metrics (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2446)
- fix: Inject instrumentation hook on Next.js versions <15 (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2445)

## 3.30.0

### Minor Changes

- feat: Add OpenAI Batch API Instrumentation (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2369)

### Patch Changes

- fix(eve): migrate provider to tracePolicy Thanks @chadhietala! (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2417)
- fix(pi-coding-agent): Instrument `streamFunction` properly (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2400)

## 3.29.0

### Minor Changes

- feat: Apply auto instrumentation with eval command (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2360)
- feat: Use new eve instrumentation hooks (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2373)
- feat: Support `datasetId` in `initDataset()` (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2398)

### Patch Changes

- fix(anthropic): Record thinking tokens as metric Thanks @dylanpulver! (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2382)
- feat: Instrument Vercel AI SDK image generation Thanks @laithmunir9! (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2402)
- fix: Don't ignore `noTraceIO` for `wrapTraced` around plain functions (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2376)
- fix(langchain): Record reasoning tokens as metric Thanks @dylanpulver! (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2393)
- fix: Preserve all OpenAI streaming chat choices in instrumentation output Thanks @jstar0! (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2387)
- ref: Remove `AsyncLocalStorage.enterWith()` usage (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2401)
- feat: Use `apiKey` arg in `loadPrompt` (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2375)

## 3.28.0

### Minor Changes

- feat: Add experimental batch evals API (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2297)
- feat: Add voyage instrumentation (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2296)

### Patch Changes

- fix(claude-agent-sdk): Correctly parent subagent tool spans (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2362)
- fix(claude-agent-sdk): Correct per-call token and cost metrics (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2348)
- fix(dataset): Enforce `_internal_btql.limit` across paginated fetches (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2344)
- deps: Bump deps (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2338)
- ref: Remove the `simple-git` dependency and use git cli instead (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2351)
- fix: Pass id and tags to scorer (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2357)
- fix: Reduce flue instrumentation memory footprint (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2356)
- chore: Update platform types (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2365)

## 3.27.0

### Minor Changes

- feat: Add instrumentation for `anthropic.beta.sessions` (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2333)
- feat: Add `@cloudflare/think` instrumentation (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2258)
- feat: Add `ollama` instrumentation (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2315)
- feat(vitest-evals): Add `meta.eval.input` Thanks @aislinnnnn! (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2318)

### Patch Changes

- feat: Add support for flue v2 (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2327)

## 3.26.0

### Minor Changes

- feat: Add `agents` instrumentation (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2257)
- feat: Add `@cloudflare/ai-chat` instrumentation (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2256)
- feat: Add instrumentation for `@huggingface/transformers` (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2271)

### Patch Changes

- fix: Capture system prompt in Strands agent model span input (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2311)
- fix(google-gen-ai): Fix output token counting for interactions API (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2307)
- fix(google-gen-ai): Fix output token counting for generate content API (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2308)
- ref: Replace diagnostic channels with proprietary global hooks (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2275)
- fix(google-adk): Fix token count in google adk (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2312)
- fix(ai-sdk): Fix type compat by returning any from `braintrustAISDKTelemetry` (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2309)

## 3.25.0

### Minor Changes

- feat: Bump auto instrumentation of Pi Coding Agent SDK to current release 0.81.1 (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2268)

### Patch Changes

- feat: Support `@openrouter/sdk` v1 (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2270)
- fix: Fix eval hanging until configured timeout resolves (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2272)
- feat: Record instrumentation name as part of span provenance (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2269)
- deps: Bump deps (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2265)
- fix(ai-sdk): Preserve HarnessAgent trace context across suspended turns. (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2262)

## 3.24.0

### Minor Changes

- feat(ai-sdk): Add HarnessAgent tracing support (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2236)
- feat: Add span origin provenance metadata to Braintrust and OpenTelemetry spans (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2226)

### Patch Changes

- deps: Bump esbuild (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2244)
- fix(eve): Capture readable reasoning on the originating LLM span across workflow resumes (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2237)
- fix: Emit canonical LangChain JS total token metrics (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2181)

## 3.23.1

### Patch Changes

- feat(claude-agent-sdk): Clean up span metadata (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2240)

## 3.23.0

### Minor Changes

- feat: Track Eve turns as individual traces and record Eve session IDs on all spans (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2230)
- feat: Add `langsmith` tracing (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2224)
- feat(strands): Log inline document, image, and video bytes as Braintrust attachments (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2229)

### Patch Changes

- fix(mastra): Record `time_to_first_token` for streaming (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2214)
- feat: Retry transient failures for internal, read-only BTQL requests used to fetch datasets, objects, spans, and prompt versions (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2227)
- fix(eve): Avoid reporting unresolved dynamic model fallbacks as model metadata (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2233)
- fix: Capture parallel tool calls in eve llm span output (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2232)

## 3.22.0

### Minor Changes

- feat: Add first party eve instrumentation (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2203)

### Patch Changes

- fix(mastra): Use the Mastra span id as the Braintrust row id so `logFeedback` attaches to the right row instead of landing as a stray (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2211)

## 3.21.0

### Minor Changes

- feat: Add `inject`/`extract` APIs for distributed tracing across service boundaries (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2141)
- fix(ai-sdk): Don't capture message history in tool spans (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2179)
- feat: Expose flag for toggling realtime mode in span fetcher (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2187)
- feat: Add scorer that exposes helpers to evaluate agents (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2146)
- feat(evals): Forward/pick up `bt eval <...> --sample N` flag (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2165)
- feat(ai-sdk): Add Workflow Agent instrumentation (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2177)

### Patch Changes

- fix: Synthesize AI SDK total token metrics from prompt and completion counts (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2174)
- fix(ai-sdk): Close `braintrustAISDKTelemetry()` parent spans with AI SDK 7 `onEnd` callbacks (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2172)
- fix(ai-sdk): Keep `wrapAISDK` model child spans correctly parented for concurrent calls sharing a model instance (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2194)
- fix: Fix function invocations by stripping `/v1/proxy` from functions endpoint (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2180)
- ref: Fork `orchestrion-js`, `import-in-the-middle` and `require-in-the-middle` (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2154)
- chore: Update platform types (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2196)
- fix: Properly anchor preview domain CORS regex (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2162)

## 3.20.0

### Minor Changes

- feat: Make flue manual instrumentation slightly cleaner with `braintrustFlueInstrumentation()` (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2159)

## 3.19.0

### Minor Changes

- feat: Add reporter for `vitest-evals` (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2142)
- feat: Add support for `@anthropic-ai/bedrock-sdk` (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2143)
- feat: Add support for `@aws-sdk/client-bedrock-runtime` (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2145)
- feat: Add support for `@strands-agents/sdk` (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2144)
- feat(flue): Remove `AsyncLocalStorage.enterWith()` usage from flue and add support for manual instrumentation for flue v1 (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2152)

### Patch Changes

- fix: Fix dataset row origin for evals and playgrounds (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2140)
- fix(anthropic): Log Anthropic system message first in span input Thanks @joshua-tj! (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2109)

## 3.18.0

### Minor Changes

- feat(ai-sdk): Add AI SDK v7 support (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2121)
- feat: Add `@earendil-works/pi-coding-agent` instrumentation (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2118)
- feat(google-genai): Add instrumentation for interactions API (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2122)
- deps: Update `bt` to v0.12.0 (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2111)
- feat: Allow inline eval cases to carry explicit origin metadata (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2104)
- feat: Add project-level classifier builder support for function push (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2095)

### Patch Changes

- fix(claude-agent-sdk): Fix subagents span nesting and input (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2119)
- fix: Fix TTFT in AI SDK v6 (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2120)
- fix(flue): Fix span nesting (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2098)
- fix: Validate inline row origin for evals (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2136)
- fix: Fix eval summaries to compare against the experiment’s explicit base experiment ID (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2124)

## 3.17.0

### Minor Changes

- feat: ship the `bt` CLI with the SDK. Installing `braintrust` now exposes a `bt` command in `node_modules/.bin` that runs the prebuilt native binary for your platform (delivered via `@braintrust/bt-*` optional dependencies). If optional dependencies are skipped (e.g. `--no-optional` / `--omit=optional`), a postinstall script downloads the matching binary from the npm registry as a fallback. (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2067)

## 3.16.0

### Minor Changes

- feat: Export `LocalTrace` (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2088)
- feat(invoke): Allow passing `overrides` to `invoke()` (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2087)

### Patch Changes

- fix(stream): Preserve multi-byte UTF-8 split across chunk boundaries (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2091)
- fix: Don't have `output` in dataset pipeline row type definition (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2089)

## 3.15.0

**Attention:** This release is technically a breaking change because it removes the `wrapFlueContext`, and `wrapFlueSession` exports for `@flue/runtime`. This release was still deemed as a minor because of the experimental state of flue and limited adoption of `@flue/runtime` instrumentation.

- feat(flue): Update flue instrumentation to use new observe hooks (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2070)

## 3.14.0

### Minor Changes

- feat(mastra): Add Mastra auto-instrumentation (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/1901)
- feat: Add `BRAINTRUST_CACHE_LOCATION` env var to control caching location (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2061)

## 3.13.0

### Minor Changes

- feat: Upwards-recursively read `.env.braintrust` containing `BRAINTRUST_API_KEY` on login in Node.js (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2049)
- feat: Add Dataset pipelines (experimental) (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/1933)
- feat: Include span id in dataset pipeline argument (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2055)

## 3.12.0

### Minor Changes

- feat: Add `@flue/runtime` instrumentation (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2037)
- feat: Add `braintrust/apply-auto-instrumentation` entrypoint for CJS/TS patching (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2038)
- feat(nextjs): Add `wrapNextjsConfigWithBraintrust` as canonical setup utility instead of webpack loader/plugin (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2033)
- feat(bundler-plugins): Add `braintrustVitePlugin`, `braintrustWebpackPlugin`, `braintrustEsbuildPlugin`, `braintrustRollupPlugin` aliases for bundler plugins and deprecate old ones (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2032)

### Patch Changes

- feat: Add OpenAI Agents SDK auto-instrumentation (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/1891)
- feat: Add LangChain and LangGraph auto-instrumentation (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/1897)
- fix(security): reject `__proto__`, `constructor`, and `prototype` keys in `mergeDicts` / `mergeDictsWithPaths` to prevent prototype pollution from untrusted merge sources (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2026)
- feat: Allow for multi project tracing by removing parent project ID restriction (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2044)
- feat: Do not collect git metadata by default when organization-level git metadata settings are absent (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2045)
- Add exponential backoff between existing `get_json` retry attempts (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/1965)

## 3.11.0

### Minor Changes

- feat: Add instrumentation for `@github/copilot-sdk` (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/1932)
- feat(vitest): Support `projectId` in `wrapVitest` (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/1993)
- feat: Add Firebase genkit instrumentation (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/1948)
- feat(mistral): Instrument classification and moderation APIs (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/1947)
- feat: Add `@openai/codex-sdk` instrumentation (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/1945)

### Patch Changes

- fix(openrouter): Capture reasoning (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/1944)
- fix(openai): Prevent reading body more than once (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/1969)
- fix(cohere): Wrap v2 subclient (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/1943)
- fix: Prevent duplicate LLM spans when multiple SDK instances are loaded in the same process (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/1973)
- fix(openrouter): Mark callModel parent spans as tasks and avoid double-counting metrics Thanks @ronaldkohhh! (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2005)
- deps: Upgrade minimatch from v9 to v10. (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2000)
- fix(groq): Capture reasoning for groq reasoning models (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/1942)
- fix(google-adk): Fix google adk agent naming (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/1950)
- fix: Cancel body consumption immediately for object store upload (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2001)
- fix(deps): Upgrade Express to remove vulnerable transitive dependencies (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/2002)
- fix(google-genai): Capture multi-turn message APIs with wrapper (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/1946)

## 3.10.0

### Minor Changes

- feat: Add dataset versioning support (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/1837)
- feat: Add `@cursor/sdk` instrumentation (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/1923)
- feat: Add auto and wrapper instrumentation for `@github/copilot-sdk`
- feat: Add experiment dataset filters to experiment metadata (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/1898)

### Patch Changes

- fix(auto-instrumentation): Skip over file transforms in bundler plugins when id is undefined (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/1886)
- fix: Fix export map for bundler plugins (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/1870)
- feat: Bump google ADK patching range to include new major `1.0.0` (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/1885)
- feat: Add instrumentation for groq-sdk (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/1866)
- fix: Correct the eval file extension shown in CLI directory warnings (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/1928)
- feat: Capture thinking with cohere (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/1861)
- fix: Capture reasoning in mistral (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/1863)
- fix(huggingface): Capture streamed tool calls (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/1848)
- fix(claude-agent-sdk): Nest built-in tools under sub-agents (https://github.com/braintrustdata/braintrust-sdk-javascript/pull/1881)

## 3.9.0

### Notable Changes

- feat: Add instrumentation for `@huggingface/inference` ([#1807](https://github.com/braintrustdata/braintrust-sdk-javascript/issues/1807))
- feat: Add `cohere-ai` instrumentation ([#1781](https://github.com/braintrustdata/braintrust-sdk-javascript/issues/1781))
- feat: Add reranking instrumentation for AI SDK and Openrouter SDK [#1824](https://github.com/braintrustdata/braintrust-sdk-javascript/pull/1824)
- feat: Instrument Google GenAI `embedContent` for text ([#1821](https://github.com/braintrustdata/braintrust-sdk-javascript/pull/1821))
- feat: Instrument Anthropic SDK tool runner ([1833](https://github.com/braintrustdata/braintrust-sdk-javascript/pull/1833))

### Other Changes

- feat: Capture grounding metadata for Google GenAI ([#1773](https://github.com/braintrustdata/braintrust-sdk-javascript/issues/1773))
- feat: Track server tool use metrics for anthropic SDK ([#1772](https://github.com/braintrustdata/braintrust-sdk-javascript/issues/1772))
- feat: Add per-input `trialCount` support to `Eval()` ([#1814](https://github.com/braintrustdata/braintrust-sdk-javascript/pull/1814))
- feat(claude-agent-sdk): Improve task lifecycle and lifecycle details ([#1777](https://github.com/braintrustdata/braintrust-sdk-javascript/issues/1777))
- feat: Add `x-bt-use-gateway` header to allowed CORS headers ([#1836](https://github.com/braintrustdata/braintrust-sdk-javascript/pull/1836))
- perf: Remove `zod` from `deepCopyEvent` ([#1796](https://github.com/braintrustdata/braintrust-sdk-javascript/issues/1796))
- fix(auto-instrumentation): Use sync channel for AI SDK CJS `streamText`/`streamObject` in v4+ ([#1768](https://github.com/braintrustdata/braintrust-sdk-javascript/issues/1768))
- fix: Give AI SDK top-level api spans type function ([#1769](https://github.com/braintrustdata/braintrust-sdk-javascript/issues/1769))
- fix(openai): Collect `logprob` and `refulsals` output for streaming APIs ([#1774](https://github.com/braintrustdata/braintrust-sdk-javascript/issues/1774))
- fix(claude-agent-sdk): Don't drop tool spans for spawning subagents ([#1779](https://github.com/braintrustdata/braintrust-sdk-javascript/issues/1779))
- fix: Capture anthropic server tool use inputs for streaming APIs ([#1776](https://github.com/braintrustdata/braintrust-sdk-javascript/issues/1776))
- fix(ai-sdk): Restore prompt cache metrics ([#1825](https://github.com/braintrustdata/braintrust-sdk-javascript/pull/1825))
- fix(openai-agents): End child spans on trace end ([#1813](https://github.com/braintrustdata/braintrust-sdk-javascript/pull/1813))
- chore(auto-instrumentation): Upgrade `@apm-js-collab/code-transformer` to v0.12.0 ([#1708](https://github.com/braintrustdata/braintrust-sdk-javascript/issues/1708))

## 3.7.1

### Patch Changes

- Preserved all streaming content block types.
- Fixed `wrapOpenAI` so it no longer breaks native private fields on the wrapped client.
- Propagated `templateFormat` in `ScorerBuilder.create()`.
- Rehydrated remote prompt parameters correctly.
- Switched the AI SDK, OpenRouter, Anthropic, Claude Agent SDK, and Google Gen AI wrappers to diagnostics channels.

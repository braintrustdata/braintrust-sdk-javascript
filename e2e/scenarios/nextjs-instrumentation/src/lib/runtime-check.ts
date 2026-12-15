import { ROOT_CONTEXT } from "@opentelemetry/api";
import { OTLPHttpJsonTraceExporter } from "@vercel/otel";
import { BraintrustExporter, braintrustOtlpConfig } from "@braintrust/otel";
import {
  BasicTracerProvider,
  SimpleSpanProcessor,
} from "@opentelemetry/sdk-trace-base";
import { initLogger } from "braintrust";

type Runtime = "edge" | "nodejs";

function requiredEnv(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`Missing required environment variable ${name}`);
  }

  return value;
}

export function getTestRunId(): string {
  return requiredEnv("BRAINTRUST_E2E_RUN_ID");
}

export function scopedName(base: string): string {
  const configuredProjectName = process.env.BRAINTRUST_E2E_PROJECT_NAME?.trim();
  if (configuredProjectName) {
    return configuredProjectName;
  }

  const suffix = getTestRunId()
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, "-");
  return `${base}-${suffix}`;
}

async function emitOtelSpan(runtime: Runtime, testRunId: string) {
  const exporter = new BraintrustExporter({
    exporter: new OTLPHttpJsonTraceExporter(
      braintrustOtlpConfig({
        apiKey: requiredEnv("BRAINTRUST_API_KEY"),
        apiUrl: requiredEnv("BRAINTRUST_API_URL"),
        parent: `project_name:${scopedName("e2e-nextjs-instrumentation")}`,
      }),
    ),
    filterAISpans: false,
  });

  const processor = new SimpleSpanProcessor(exporter);
  const provider = new BasicTracerProvider({ spanProcessors: [processor] });

  // Start from the root context: on Edge, the active context holds Next.js'
  // own "executing api route" span from the @vercel/otel provider registered in
  // instrumentation.ts. That provider batches spans and only flushes per request
  // through Vercel's request context, which `next start` lacks, so the parent
  // would never be exported and this span would point to a missing parent.
  await provider
    .getTracer("nextjs-instrumentation-e2e")
    .startActiveSpan(
      `nextjs ${runtime} otel span`,
      {},
      ROOT_CONTEXT,
      async (span) => {
        span.setAttribute("runtime", runtime);
        span.setAttribute("scenario", "nextjs-instrumentation");
        span.setAttribute("testRunId", testRunId);
        span.end();
      },
    );

  await processor.forceFlush();
  await provider.shutdown();
}

export async function runRuntimeCheck(runtime: Runtime) {
  const testRunId = getTestRunId();
  const projectName = scopedName(`e2e-nextjs-instrumentation-${runtime}`);
  const loggerSpanName = `nextjs ${runtime} logger span`;
  const otelSpanName = `nextjs ${runtime} otel span`;
  const route = `/api/smoke-test/${runtime === "nodejs" ? "node" : runtime}`;
  const metadata = {
    runtime,
    scenario: "nextjs-instrumentation",
    testRunId,
    transport: "http",
  };

  const logger = initLogger({ projectName });

  await logger.traced(
    async (rootSpan) => {
      rootSpan.log({
        input: {
          route,
          runtime,
        },
        metadata,
        output: {
          ok: true,
          route,
          runtime,
        },
      });
    },
    {
      name: loggerSpanName,
      event: {
        input: {
          route,
          runtime,
        },
        metadata,
      },
    },
  );

  await logger.flush();

  await emitOtelSpan(runtime, testRunId);

  return {
    instrumentationRegistered: Boolean(
      (globalThis as { __btNextjsInstrumentationRegistered?: boolean })
        .__btNextjsInstrumentationRegistered,
    ),
    loggerSpanName,
    otelSpanName,
    projectName,
    route,
    runtime,
    success: true,
    testRunId,
  };
}

export function formatRouteError(error: unknown) {
  if (error instanceof Error) {
    return {
      message: error.message,
      name: error.name,
    };
  }

  return {
    message: String(error),
    name: "UnknownError",
  };
}

import { initLogger, startSpan } from "braintrust";
import { getTestRunId, runMain } from "../../helpers/scenario-runtime";

async function main() {
  const testRunId = getTestRunId();
  // The harness also sets BRAINTRUST_API_KEY. The ingestKey option takes
  // precedence over it.
  const ingestKey = new URL("/ingest", process.env.BRAINTRUST_API_URL);
  ingestKey.username = "bt-ik-e2e-ingest-key";
  const logger = initLogger({ ingestKey: ingestKey.toString() });

  await logger.traced(
    async (rootSpan) => {
      const childSpan = startSpan({
        name: "ingest-key-child",
        event: {
          input: { step: "child", testRunId },
          metadata: { kind: "ingest-key-child", testRunId },
        },
      });
      const headers = childSpan.inject();
      childSpan.log({ output: { propagatedHeaders: Object.keys(headers) } });
      childSpan.end();

      logger.logFeedback({ id: rootSpan.id, scores: { ignored: 1 } });

      rootSpan.log({ output: { status: "ok" } });
    },
    {
      name: "ingest-key-root",
      event: {
        input: { scenario: "ingest-key-logging", testRunId },
        metadata: { scenario: "ingest-key-logging", testRunId },
      },
    },
  );

  await logger.flush();
}

runMain(main);

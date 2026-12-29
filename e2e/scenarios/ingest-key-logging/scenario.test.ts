import { expect, test } from "vite-plus/test";
import { resolveFileSnapshotPath } from "../../helpers/file-snapshot";
import {
  prepareScenarioDir,
  resolveScenarioDir,
  withScenarioHarness,
} from "../../helpers/scenario-harness";
import { matchSpanTreeSnapshot } from "../../helpers/span-tree";
import { findLatestSpan } from "../../helpers/trace-selectors";

const scenarioDir = await prepareScenarioDir({
  scenarioDir: resolveScenarioDir(import.meta.url),
});
const spanTreeSnapshotPath = resolveFileSnapshotPath(
  import.meta.url,
  "span-tree.json",
);

test("ingest-key-logging only sends logs with the ingest key", async () => {
  await withScenarioHarness(
    async ({ requestCursor, requestsAfter, runScenarioDir, testRunEvents }) => {
      const cursor = requestCursor();

      await runScenarioDir({ scenarioDir });

      const requests = requestsAfter(cursor);
      expect(requests.length).toBeGreaterThan(0);
      for (const request of requests) {
        expect(`${request.method} ${request.path}`).toBe("POST /ingest");
        expect(request.headers.authorization).toBe(
          "Bearer bt-ik-e2e-ingest-key",
        );
      }

      const rows = requests.flatMap((request) =>
        Array.isArray((request.jsonBody as { rows?: unknown[] }).rows)
          ? (request.jsonBody as { rows: Record<string, unknown>[] }).rows
          : [],
      );
      for (const row of rows) {
        expect(row.log_id).toBe("g");
        expect(row).not.toHaveProperty("project_id");
        expect(row).not.toHaveProperty("_audit_source");
      }

      const capturedEvents = testRunEvents();
      const root = findLatestSpan(capturedEvents, "ingest-key-root");
      const child = findLatestSpan(capturedEvents, "ingest-key-child");
      expect(child?.span.parentIds).toEqual([root?.span.id ?? ""]);
      expect(root?.scores).toBeUndefined();

      await matchSpanTreeSnapshot(capturedEvents, spanTreeSnapshotPath);
    },
  );
});

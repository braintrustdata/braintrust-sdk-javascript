import { expect, test } from "vite-plus/test";
import {
  formatJsonFileSnapshot,
  matchFileSnapshot,
  resolveFileSnapshotPath,
} from "../../helpers/file-snapshot";
import type { Json } from "../../helpers/normalize";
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
const lateUpdatePayloadsSnapshotPath = resolveFileSnapshotPath(
  import.meta.url,
  "late-update-payloads.json",
);

test("trace-context-and-continuation supports reattachment and late span updates", async () => {
  await withScenarioHarness(
    async ({
      events,
      payloads,
      runNodeScenarioDir,
      runScenarioDir,
      testRunEvents,
      testRunId,
    }) => {
      const { stdout } = await runScenarioDir({ scenarioDir });

      const capturedEvents = testRunEvents();
      const root = findLatestSpan(capturedEvents, "context-root");
      const currentChild = findLatestSpan(capturedEvents, "current-child");
      const reattachedChild = findLatestSpan(
        capturedEvents,
        "reattached-child",
      );
      const lateUpdate = findLatestSpan(capturedEvents, "late-update");

      expect(root).toBeDefined();
      expect(currentChild).toBeDefined();
      expect(reattachedChild).toBeDefined();
      expect(lateUpdate).toBeDefined();

      expect(currentChild?.span.parentIds).toEqual([root?.span.id ?? ""]);
      expect(reattachedChild?.span.parentIds).toEqual([root?.span.id ?? ""]);
      expect(reattachedChild?.span.rootId).toBe(root?.span.rootId);
      expect(lateUpdate?.row.metadata).toMatchObject({
        patched: true,
        testRunId,
      });
      expect(lateUpdate?.row.output).toEqual({
        state: "updated",
      });

      await matchSpanTreeSnapshot(capturedEvents, spanTreeSnapshotPath);

      const mutationRows = payloads()
        .flatMap((payload) => payload.rows)
        .filter((row) => {
          const metadata =
            row.metadata && typeof row.metadata === "object"
              ? row.metadata
              : null;
          return (
            metadata !== null &&
            "testRunId" in metadata &&
            (metadata as Record<string, unknown>).testRunId === testRunId &&
            row.id === lateUpdate?.row.id
          );
        });

      await matchFileSnapshot(
        formatJsonFileSnapshot(mutationRows as Json),
        lateUpdatePayloadsSnapshotPath,
      );

      await runScenarioDir({
        scenarioDir,
        entry: "invoke-scorer.ts",
        env: { BRAINTRUST_TRACE_PARENT: stdout.trim() },
      });
      const score = findLatestSpan(events(), "score");
      const child = findLatestSpan(events(), "score-child");
      expect(score?.row.project_id).toBe(root?.row.project_id);
      expect(score?.span.parentIds).toEqual([root?.span.id]);
      expect(child?.span.parentIds).toEqual([score?.span.id]);
      expect(child?.span.rootId).toBe(root?.span.rootId);

      await runNodeScenarioDir({
        scenarioDir,
        entry: "invoke-eval.mjs",
        env: {
          BT_EVAL_DEV_REQUEST_JSON: JSON.stringify({
            name: "remote-eval",
            data: { data: [{ input: 2 }] },
            parent: {
              object_type: "project_logs",
              object_id: root?.row.project_id,
              row_ids: {
                id: root?.row.id,
                span_id: root?.span.id,
                root_span_id: root?.span.rootId,
              },
              propagated_event: { metadata: { testRunId } },
            },
          }),
        },
      });
      const evaluation = findLatestSpan(testRunEvents(), "eval");
      expect(evaluation?.row.project_id).toBe(root?.row.project_id);
      expect(evaluation?.span.parentIds).toEqual([root?.span.id]);
      expect(evaluation?.span.rootId).toBe(root?.span.rootId);
      expect(evaluation?.output).toBe(4);
    },
  );
});

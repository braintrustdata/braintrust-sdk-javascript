import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { Eval } from "braintrust";

// Match how bt eval --dev loads the parser from the user's SDK installation.
const require = createRequire(import.meta.url);
const requireFromBraintrust = createRequire(require.resolve("braintrust"));
const util = requireFromBraintrust("braintrust/util");
assert.deepEqual(Object.keys(util), ["parseParent"]);

assert(process.env.BT_EVAL_DEV_REQUEST_JSON);
const request = JSON.parse(process.env.BT_EVAL_DEV_REQUEST_JSON);

await Eval(
  request.name,
  { data: request.data.data, task: (input) => input * 2, scores: [] },
  { parent: util.parseParent(request.parent) },
);

// @ts-check
/** @type {import("test-cassettes").FilterSpec} */
export const filter = [
  "default",
  // Google batches get a random display name on every run.
  { ignoreBodyFields: ["batch.displayName"] },
];

/** @type {import("test-cassettes").RedactionSpec} */
export const redact = [
  "paranoid",
  { redactBodyFields: ["webhookSigningSecret"] },
];

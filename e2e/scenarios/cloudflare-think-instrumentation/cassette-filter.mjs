// @ts-check
/** @type {import("test-cassettes").FilterSpec} */
export const filter = [
  "default",
  {
    ignoreBodyFields: [
      "experimental_generateMessageId",
      "messageId",
      "messages.*.id",
      "messages.*.experimental_messageId",
    ],
  },
];

// @ts-check
/** @type {import("test-cassettes").FilterSpec} */
export const filter = [
  "default",
  {
    normalizeRequest(req) {
      const url = new URL(req.url);
      if (
        req.method === "POST" &&
        url.hostname === "api.openai.com" &&
        url.pathname === "/v1/chat/completions"
      ) {
        return { ...req, body: { kind: "empty" } };
      }
      return req;
    },
  },
];

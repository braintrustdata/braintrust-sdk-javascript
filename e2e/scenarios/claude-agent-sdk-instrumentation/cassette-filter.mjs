// @ts-check
/** @type {import("test-cassettes").FilterSpec} */
export const filter = [
  "default",
  {
    normalizeRequest(req) {
      const url = new URL(req.url);
      if (req.method !== "POST" || url.hostname !== "api.anthropic.com") {
        return req;
      }

      // Claude can send a title request at the same time as a model request.
      // Give each request class a separate cassette sequence. Large request
      // bodies contain volatile Claude system data, so match them by order.
      const body = req.body?.kind === "json" ? req.body.value : undefined;
      let requestClass =
        body &&
        typeof body === "object" &&
        "output_config" in body &&
        body.output_config &&
        typeof body.output_config === "object" &&
        "format" in body.output_config
          ? "title"
          : "model";
      // The background echo subagent can call the model while its parent is
      // still running. Match its requests independently of that ordering.
      if (
        body &&
        typeof body === "object" &&
        "system" in body &&
        Array.isArray(body.system) &&
        body.system.some((block) =>
          block?.text?.startsWith("Reply with exactly BACKGROUND_OK."),
        )
      ) {
        requestClass = "background-echo";
      }
      url.pathname = `${url.pathname}/__cassette_${requestClass}`;

      return {
        ...req,
        body: { kind: "empty" },
        url: url.toString(),
      };
    },
  },
];

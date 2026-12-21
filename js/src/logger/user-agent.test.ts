import { createServer } from "node:http";
import { expect, test, vi } from "vite-plus/test";
import { SDK_VERSION } from "../sdk-version";
import {
  BraintrustState,
  initLogger,
  uploadLogs3OverflowPayload,
} from "./core";

test("identifies Braintrust requests on the wire and preserves caller headers", async () => {
  const requests = new Map<string, string | undefined>();
  const server = createServer((request, response) => {
    const path = new URL(request.url!, "http://localhost").pathname;
    requests.set(path, request.headers["user-agent"]);
    request.resume();
    response.setHeader("Content-Type", "application/json");
    if (path === "/api/apikey/login") {
      response.end(
        JSON.stringify({
          org_info: [{ id: "org", name: "org", api_url: url }],
        }),
      );
    } else {
      response.end("{}");
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing port");
  const url = `http://127.0.0.1:${address.port}`;
  vi.stubEnv("BRAINTRUST_API_URL", url);
  try {
    const options = {
      apiKey: "test-credential",
      appUrl: url,
      noExitFlush: true,
    };
    const state = new BraintrustState(options);
    await state.login({});
    const expected = `braintrust-sdk-javascript/${SDK_VERSION}`;
    expect(requests.get("/api/apikey/login")).toBe(expected);

    requests.delete("/api/apikey/login");
    const loader = new BraintrustState(options);
    const loaderState = await loader._internalGetLoaderState(
      await loader._internalResolveLoaderLoginOptions({}),
    );
    expect(requests.get("/api/apikey/login")).toBe(expected);
    await loaderState.apiConn().get("loader");
    expect(requests.get("/loader")).toBe(expected);

    await state.apiConn().get("rest");
    expect(requests.get("/rest")).toBe(expected);
    await state.apiConn().get("custom-get", undefined, {
      headers: new Headers({ "uSeR-aGeNt": "caller-get" }),
    });
    await state.apiConn().post(
      "custom-post",
      {},
      {
        headers: [["USER-AGENT", "caller-post"]],
      },
    );
    expect(requests.get("/custom-get")).toBe("caller-get");
    expect(requests.get("/custom-post")).toBe("caller-post");

    const logger = initLogger({
      state,
      projectId: "00000000-0000-0000-0000-000000000001",
      setCurrent: false,
    });
    logger.log({ input: "hello" });
    await logger.flush();
    expect(requests.get("/logs3")).toBe(expected);

    await uploadLogs3OverflowPayload(
      { method: "PUT", signedUrl: `${url}/storage`, key: "test" },
      "{}",
    );
    expect(requests.has("/storage")).toBe(true);
    expect(requests.get("/storage")).not.toContain(
      "braintrust-sdk-javascript/",
    );
  } finally {
    vi.unstubAllEnvs();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

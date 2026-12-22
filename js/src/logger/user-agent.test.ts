import { createServer, type IncomingHttpHeaders } from "node:http";
import { expect, test, vi } from "vite-plus/test";
import { SDK_VERSION } from "../sdk-version";
import {
  BraintrustState,
  initLogger,
  uploadLogs3OverflowPayload,
} from "./core";

test("identifies Braintrust requests on the wire and preserves caller headers", async () => {
  const requests = new Map<string, IncomingHttpHeaders>();
  const server = createServer((request, response) => {
    const path = new URL(request.url!, "http://localhost").pathname;
    requests.set(path, request.headers);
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
    const fetch = vi.fn(globalThis.fetch);
    const options = {
      fetch,
      apiKey: "test-credential",
      appUrl: url,
      noExitFlush: true,
    };
    const state = new BraintrustState(options);
    await state.login({});
    const expected = `braintrust-sdk-javascript/${SDK_VERSION}`;
    expect(fetch.mock.calls[0][1]?.headers).toHaveProperty(
      "x-bt-user-agent",
      expected,
    );
    expect(requests.get("/api/apikey/login")?.["x-bt-user-agent"]).toBe(
      expected,
    );

    requests.delete("/api/apikey/login");
    const loader = new BraintrustState(options);
    const loaderState = await loader._internalGetLoaderState(
      await loader._internalResolveLoaderLoginOptions({}),
    );
    expect(requests.get("/api/apikey/login")?.["x-bt-user-agent"]).toBe(
      expected,
    );
    await loaderState.apiConn().get("loader");
    expect(requests.get("/loader")?.["x-bt-user-agent"]).toBe(expected);

    await state.apiConn().get("rest");
    expect(requests.get("/rest")?.["x-bt-user-agent"]).toBe(expected);
    await state.apiConn().get("custom-get", undefined, {
      headers: new Headers({
        "uSeR-aGeNt": "caller-get",
        "x-bt-USER-agent": "incorrect-sdk",
      }),
    });
    await state.apiConn().post(
      "custom-post",
      {},
      {
        headers: [["USER-AGENT", "caller-post"]],
      },
    );
    expect(requests.get("/custom-get")).toMatchObject({
      "user-agent": "caller-get",
      "x-bt-user-agent": expected,
    });
    expect(requests.get("/custom-post")).toMatchObject({
      "user-agent": "caller-post",
      "x-bt-user-agent": expected,
    });

    const logger = initLogger({
      state,
      projectId: "00000000-0000-0000-0000-000000000001",
      setCurrent: false,
    });
    logger.log({ input: "hello" });
    await logger.flush();
    expect(requests.get("/logs3")?.["x-bt-user-agent"]).toBe(expected);

    await uploadLogs3OverflowPayload(
      { method: "PUT", signedUrl: `${url}/storage`, key: "test" },
      "{}",
    );
    expect(requests.has("/storage")).toBe(true);
    expect(requests.get("/storage")?.["x-bt-user-agent"]).toBeUndefined();
  } finally {
    vi.unstubAllEnvs();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

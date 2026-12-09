import { once } from "node:events";
import { mkdtemp, readFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createCassetteServer,
  createJsonFileStore,
  type CassetteServerOptions,
} from "test-cassettes";
import { afterEach, expect, test } from "vite-plus/test";
import { WebSocketServer } from "ws";

const servers: Server[] = [];
afterEach(async () => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});

/** An upstream WebSocket server, reachable through the `/provider` route. */
async function startUpstream(
  configure: (wss: WebSocketServer, server: Server) => void,
): Promise<string> {
  const server = createServer();
  const wss = new WebSocketServer({
    server,
    handleProtocols: (protocols) =>
      protocols.has("provider.v1") ? "provider.v1" : false,
  });
  configure(wss, server);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  servers.push(server);
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

async function cassetteOptions(
  upstreamOrigin: string,
): Promise<Omit<CassetteServerOptions, "mode"> & { rootDir: string }> {
  const rootDir = await mkdtemp(join(tmpdir(), "cassette-websocket-"));
  return {
    rootDir,
    name: "socket",
    store: createJsonFileStore({ rootDir }),
    routes: [{ prefix: "/provider", upstreamOrigin }],
  };
}

function connect(url: string, protocols: string[] = []): Promise<WebSocket> {
  const socket = new WebSocket(url.replace(/^http/, "ws"), protocols);
  socket.binaryType = "arraybuffer";
  return new Promise((resolve, reject) => {
    socket.onopen = () => resolve(socket);
    socket.onerror = () => reject(new Error("WebSocket failed to open"));
  });
}

function nextMessage(socket: WebSocket): Promise<string | Buffer> {
  return new Promise((resolve) => {
    socket.addEventListener(
      "message",
      (event) =>
        resolve(
          typeof event.data === "string"
            ? event.data
            : Buffer.from(event.data as ArrayBuffer),
        ),
      { once: true },
    );
  });
}

function closeEvent(
  socket: WebSocket,
): Promise<{ code: number; reason: string }> {
  return new Promise((resolve) =>
    socket.addEventListener(
      "close",
      ({ code, reason }) => resolve({ code, reason }),
      { once: true },
    ),
  );
}

/** Run one session: the provider answers each message, then closes. */
async function converse(url: string, protocols: string[]) {
  const socket = await connect(`${url}/provider/session?model=m`, protocols);
  const protocol = socket.protocol;
  const greeting = nextMessage(socket);
  const closed = closeEvent(socket);
  const received = [await greeting];
  socket.send("first");
  received.push(await nextMessage(socket));
  socket.send(new Uint8Array([1, 2, 3]));
  received.push(await nextMessage(socket));
  socket.send("bye");
  const { code, reason } = await closed;
  return { protocol, received, code, reason };
}

function interactiveUpstream(wss: WebSocketServer) {
  wss.on("connection", (socket) => {
    socket.send(JSON.stringify({ type: "ready", token: "session-secret" }));
    socket.on("message", (data, isBinary) => {
      const text = data.toString();
      if (isBinary) socket.send(Buffer.from([4, 5, 6]), { binary: true });
      else if (text === "bye")
        socket.close(4000, "done Bearer upstream-secret");
      else socket.send(`echo ${text} Bearer upstream-secret`);
    });
  });
}

test("records an interactive WebSocket session and replays it in order", async () => {
  const upstreamOrigin = await startUpstream(interactiveUpstream);
  const options = await cassetteOptions(upstreamOrigin);
  const recorder = createCassetteServer({ ...options, mode: "record" });
  await recorder.start();
  const recorded = await converse(recorder.url, [
    "provider.v1",
    "provider-auth.client-secret",
  ]);
  await recorder.stop();
  expect(recorded).toEqual({
    protocol: "provider.v1",
    received: [
      JSON.stringify({ type: "ready", token: "session-secret" }),
      "echo first Bearer upstream-secret",
      Buffer.from([4, 5, 6]),
    ],
    code: 4000,
    reason: "done Bearer upstream-secret",
  });

  const saved = await readFile(
    join(options.rootDir, "socket.cassette.json"),
    "utf8",
  );
  expect(saved).not.toContain("client-secret");
  expect(saved).not.toContain("session-secret");
  expect(saved).not.toContain("upstream-secret");
  expect(await options.store.load("socket")).toMatchObject({
    entries: [
      {
        matchKey: expect.stringMatching(/^GET 127\.0\.0\.1:\d+\/session$/),
        request: {
          method: "GET",
          url: expect.stringMatching(/^ws:\/\/.+\/session\?model=m$/),
        },
        response: {
          status: 101,
          headers: { "sec-websocket-protocol": "provider.v1" },
          websocket: {
            messages: [
              { from: "server", text: expect.any(String) },
              { from: "client", text: "first" },
              { from: "server", text: "echo first [REDACTED]" },
              { from: "client", base64: "AQID" },
              { from: "server", base64: "BAUG" },
              { from: "client", text: "bye" },
            ],
            close: { from: "server", code: 4000, reason: "done [REDACTED]" },
          },
        },
      },
    ],
  });

  const replay = createCassetteServer({ ...options, mode: "replay" });
  await replay.start();
  const replayed = await converse(replay.url, [
    "provider.v1",
    "provider-auth.placeholder",
  ]);
  await replay.stop();
  expect(replayed).toEqual({
    ...recorded,
    received: [
      JSON.stringify({ type: "ready", token: "[REDACTED]" }),
      "echo first [REDACTED]",
      Buffer.from([4, 5, 6]),
    ],
    reason: "done [REDACTED]",
  });
});

test("waits for the client to close when the client closed during recording", async () => {
  const upstreamOrigin = await startUpstream((wss) =>
    wss.on("connection", (socket) =>
      socket.on("message", (data) => socket.send(`ack ${data.toString()}`)),
    ),
  );
  const options = await cassetteOptions(upstreamOrigin);
  for (const mode of ["record", "replay"] as const) {
    const cassette = createCassetteServer({ ...options, mode });
    await cassette.start();
    const socket = await connect(`${cassette.url}/provider/session`);
    socket.send("hello");
    expect(await nextMessage(socket)).toBe("ack hello");
    const closed = closeEvent(socket);
    socket.close(1000, "client done");
    expect((await closed).code).toBe(1000);
    await cassette.stop();
  }
  expect(await options.store.load("socket")).toMatchObject({
    entries: [
      {
        response: {
          websocket: {
            close: { from: "client", code: 1000, reason: "client done" },
          },
        },
      },
    ],
  });
});

test("records and replays a rejected WebSocket handshake", async () => {
  const upstreamOrigin = await startUpstream((wss, server) => {
    wss.close();
    server.removeAllListeners("upgrade");
    server.on("upgrade", (_req, socket) =>
      socket.end(
        'HTTP/1.1 403 Forbidden\r\ncontent-type: application/json\r\ncontent-length: 17\r\n\r\n{"error":"nope!"}',
      ),
    );
  });
  const options = await cassetteOptions(upstreamOrigin);
  for (const mode of ["record", "replay"] as const) {
    const cassette = createCassetteServer({ ...options, mode });
    await cassette.start();
    await expect(connect(`${cassette.url}/provider/session`)).rejects.toThrow(
      "WebSocket failed to open",
    );
    await cassette.stop();
  }
  expect(await options.store.load("socket")).toMatchObject({
    entries: [
      {
        response: {
          status: 403,
          body: { kind: "json", value: { error: "nope!" } },
        },
      },
    ],
  });
});

test("reports unrecorded WebSocket connections and extra client messages", async () => {
  const upstreamOrigin = await startUpstream((wss) =>
    wss.on("connection", (socket) =>
      socket.on("message", () => socket.send("ack")),
    ),
  );
  const options = await cassetteOptions(upstreamOrigin);
  const recorder = createCassetteServer({ ...options, mode: "record" });
  await recorder.start();
  const recording = await connect(`${recorder.url}/provider/session`);
  recording.send("one");
  await nextMessage(recording);
  recording.close();
  await closeEvent(recording);
  await recorder.stop();

  const extra = createCassetteServer({ ...options, mode: "replay" });
  await extra.start();
  const socket = await connect(`${extra.url}/provider/session`);
  socket.send("one");
  await nextMessage(socket);
  socket.send("two");
  socket.close();
  await closeEvent(socket);
  await expect(extra.stop()).rejects.toThrow(
    "received more client messages than were recorded",
  );

  const miss = createCassetteServer({ ...options, mode: "replay" });
  await miss.start();
  await expect(connect(`${miss.url}/provider/other`)).rejects.toThrow(
    "WebSocket failed to open",
  );
  await expect(miss.stop()).rejects.toThrow("Cassette miss for GET");
});

test("reports client messages that differ from the recording after redaction", async () => {
  const upstreamOrigin = await startUpstream((wss) =>
    wss.on("connection", (socket) =>
      socket.on("message", () => socket.send("ack")),
    ),
  );
  const options = await cassetteOptions(upstreamOrigin);
  const session = async (mode: "record" | "replay", messages: string[]) => {
    const cassette = createCassetteServer({ ...options, mode });
    await cassette.start();
    const socket = await connect(`${cassette.url}/provider/session`);
    for (const message of messages) {
      socket.send(message);
      await nextMessage(socket);
    }
    socket.close();
    await closeEvent(socket);
    return cassette.stop();
  };
  await session("record", ["Bearer record-secret", "hello"]);
  await expect(
    session("replay", ["Bearer replay-secret", "hello"]),
  ).resolves.toBeUndefined();
  await expect(
    session("replay", ["Bearer replay-secret", "goodbye"]),
  ).rejects.toThrow(
    "received client message 2 that differs from the recording",
  );
  await expect(session("replay", ["Bearer replay-secret"])).rejects.toThrow(
    "closed after 1 of 2 recorded client messages",
  );
});

test("replays overlapping WebSocket sessions in the order they opened", async () => {
  const upstreamOrigin = await startUpstream((wss) => {
    let connections = 0;
    wss.on("connection", (socket) => {
      connections += 1;
      socket.send(`session ${connections}`);
    });
  });
  const options = await cassetteOptions(upstreamOrigin);
  for (const mode of ["record", "replay"] as const) {
    const cassette = createCassetteServer({ ...options, mode });
    await cassette.start();
    const first = await connect(`${cassette.url}/provider/session`);
    expect(await nextMessage(first)).toBe("session 1");
    const second = await connect(`${cassette.url}/provider/session`);
    expect(await nextMessage(second)).toBe("session 2");
    // The second session closes first.
    second.close();
    await closeEvent(second);
    first.close();
    await closeEvent(first);
    await cassette.stop();
  }
});

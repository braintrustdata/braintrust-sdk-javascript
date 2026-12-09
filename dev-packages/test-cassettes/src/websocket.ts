import type { IncomingHttpHeaders, IncomingMessage } from "node:http";
import { STATUS_CODES } from "node:http";
import type { Duplex } from "node:stream";
import { type RawData, WebSocket, WebSocketServer } from "ws";
import type {
  RecordedResponse,
  RecordedWebSocket,
  WebSocketMessage,
} from "./cassette";
import { encodeBody } from "./serializer";

/** Handshake headers that belong to one connection and must not be forwarded. */
const HANDSHAKE_HEADERS = new Set([
  "connection",
  "host",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "sec-websocket-extensions",
  "sec-websocket-key",
  "sec-websocket-protocol",
  "sec-websocket-version",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
]);

/**
 * Open the upstream WebSocket, then accept the client upgrade with the same
 * subprotocol and forward every message in both directions. Resolves with the
 * recorded handshake and messages after both sides have closed. A rejected
 * upstream handshake is written back to the client and recorded as a plain
 * HTTP response.
 */
export function proxyWebSocket(
  req: IncomingMessage,
  socket: Duplex,
  head: Buffer,
  url: string,
  sessions: Set<WebSocket>,
): Promise<RecordedResponse> {
  return new Promise((resolve, reject) => {
    const headers: Record<string, string | string[]> = {};
    for (const [key, value] of Object.entries(req.headers)) {
      if (value !== undefined && !HANDSHAKE_HEADERS.has(key.toLowerCase())) {
        headers[key] = value;
      }
    }
    const upstream = new WebSocket(url, offeredProtocols(req.headers), {
      headers,
    });
    sessions.add(upstream);
    upstream.once("close", () => sessions.delete(upstream));
    // True once the client handshake has an answer: an upgrade or a rejection.
    let answered = false;
    let upgraded = false;
    socket.once("close", () => {
      if (upgraded) return;
      upstream.terminate();
      reject(new Error("WebSocket client left before the upgrade finished"));
    });

    upstream.once("unexpected-response", (_request, response) => {
      answered = true;
      const chunks: Buffer[] = [];
      response.on("data", (chunk: Buffer) => chunks.push(chunk));
      response.once("error", reject);
      response.once("end", () => {
        const body = Buffer.concat(chunks);
        const status = response.statusCode ?? 502;
        const headers = Object.fromEntries(
          Object.entries(response.headers).flatMap(([key, value]) =>
            value === undefined ? [] : [[key, String(value)]],
          ),
        );
        rejectUpgrade(socket, status, headers, body);
        upstream.terminate();
        resolve({
          status,
          ...(response.statusMessage
            ? { statusText: response.statusMessage }
            : {}),
          headers,
          body: encodeBody(body, headers["content-type"]),
        });
      });
    });
    // After the handshake, the close event ends the client connection too.
    upstream.on("error", (error) => {
      if (answered) return;
      answered = true;
      rejectUpgrade(socket, 502, {}, Buffer.from(error.message));
      reject(error);
    });

    upstream.once("open", () => {
      answered = true;
      const protocol = upstream.protocol;
      const server = new WebSocketServer({
        noServer: true,
        handleProtocols: () => protocol || false,
      });
      server.handleUpgrade(req, socket, head, (client) => {
        upgraded = true;
        sessions.add(client);
        const messages: WebSocketMessage[] = [];
        let close: RecordedWebSocket["close"] | undefined;
        const forward =
          (from: "client" | "server", target: WebSocket) =>
          (data: RawData, isBinary: boolean) => {
            const bytes = toBuffer(data);
            messages.push(
              isBinary
                ? { from, base64: bytes.toString("base64") }
                : { from, text: bytes.toString("utf8") },
            );
            if (target.readyState === WebSocket.OPEN) {
              target.send(bytes, { binary: isBinary });
            }
          };
        const closeOther =
          (from: "client" | "server", target: WebSocket) =>
          (code: number, reason: Buffer) => {
            close ??= { from, code, reason: reason.toString("utf8") };
            closeLike(target, code, reason.toString("utf8"));
          };
        client.on("message", forward("client", upstream));
        upstream.on("message", forward("server", client));
        client.once("close", closeOther("client", upstream));
        upstream.once("close", closeOther("server", client));
        // A failed socket still emits close, which ends the other side.
        client.on("error", () => {});

        Promise.all([closed(client), closed(upstream)]).then(() => {
          sessions.delete(client);
          resolve({
            status: 101,
            headers: protocol ? { "sec-websocket-protocol": protocol } : {},
            body: { kind: "empty" },
            websocket: { messages, close: close! },
          });
        }, reject);
      });
    });
  });
}

/**
 * Accept the client upgrade and play the recorded messages back. Each server
 * message is sent after the client has sent every client message that came
 * before it during recording, so interactive protocols keep their order.
 * Client messages are compared with the recording after `normalize`.
 * `onMiss` fires once, for the first client message that differs from the
 * recording or that the recording does not have, or for a client that closes
 * before it sent every recorded client message.
 */
export function replayWebSocket(
  req: IncomingMessage,
  socket: Duplex,
  head: Buffer,
  recorded: RecordedResponse,
  sessions: Set<WebSocket>,
  normalize: (message: WebSocketMessage) => string,
  onMiss: (reason: string) => void,
): Promise<void> {
  const { messages, close } = recorded.websocket!;
  const protocol = recorded.headers["sec-websocket-protocol"];
  const server = new WebSocketServer({
    noServer: true,
    handleProtocols: (offered) =>
      protocol !== undefined && offered.has(protocol) ? protocol : false,
  });
  const expected = messages
    .filter((m) => m.from === "client")
    .map((m) => normalize(m));

  return new Promise((resolve) => {
    // Also settles when the upgrade fails before a client connection exists.
    socket.once("close", () => resolve());
    server.handleUpgrade(req, socket, head, (client) => {
      sessions.add(client);
      let received = 0;
      let missed = false;
      let clientClosed = false;
      let wake = () => {};
      client.on("message", (data, isBinary) => {
        const bytes = toBuffer(data);
        const actual = normalize(
          isBinary
            ? { from: "client", base64: bytes.toString("base64") }
            : { from: "client", text: bytes.toString("utf8") },
        );
        if (!missed && received >= expected.length) {
          missed = true;
          onMiss("received more client messages than were recorded");
        } else if (!missed && actual !== expected[received]) {
          missed = true;
          onMiss(
            `received client message ${received + 1} that differs from the recording`,
          );
        }
        received += 1;
        wake();
      });
      client.on("error", () => {});
      client.once("close", () => {
        if (!missed && received < expected.length) {
          missed = true;
          onMiss(
            `closed after ${received} of ${expected.length} recorded client messages`,
          );
        }
        clientClosed = true;
        sessions.delete(client);
        wake();
        resolve();
      });

      void (async () => {
        let clientMessages = 0;
        for (const message of messages) {
          if (message.from === "client") {
            clientMessages += 1;
            while (received < clientMessages && !clientClosed) {
              await new Promise<void>((resume) => (wake = resume));
            }
          } else if ("text" in message) {
            client.send(message.text);
          } else {
            client.send(Buffer.from(message.base64, "base64"), {
              binary: true,
            });
          }
          if (clientClosed) return;
        }
        if (close.from === "server")
          closeLike(client, close.code, close.reason);
      })();
    });
  });
}

/** Answer an upgrade request with a plain HTTP response and end the socket. */
export function rejectUpgrade(
  socket: Duplex,
  status: number,
  headers: Record<string, string>,
  body: Uint8Array,
): void {
  if (!socket.writable) return;
  const lines = [
    `HTTP/1.1 ${status} ${STATUS_CODES[status] ?? ""}`,
    ...Object.entries(headers)
      .filter(([key]) => !HANDSHAKE_HEADERS.has(key.toLowerCase()))
      .filter(([key]) => key.toLowerCase() !== "content-length")
      .map(([key, value]) => `${key}: ${value}`),
    `content-length: ${body.byteLength}`,
    "connection: close",
  ];
  socket.end(
    Buffer.concat([Buffer.from(`${lines.join("\r\n")}\r\n\r\n`), body]),
  );
}

/** Convert the upstream origin of a route to the matching WebSocket scheme. */
export function toWebSocketUrl(url: string): string {
  return url.replace(/^http/, "ws");
}

function offeredProtocols(headers: IncomingHttpHeaders): string[] {
  return (headers["sec-websocket-protocol"] ?? "")
    .split(",")
    .map((protocol) => protocol.trim())
    .filter(Boolean);
}

/** Close `target` the same way the other side closed its connection. */
function closeLike(target: WebSocket, code: number, reason: string): void {
  if (target.readyState >= WebSocket.CLOSING) return;
  // 1005 means the close frame had no status code. 1006 means the connection
  // dropped without a close frame. Neither code may be sent in a close frame.
  if (code === 1005) target.close();
  else if (code === 1006) target.terminate();
  else target.close(code, reason);
}

function closed(ws: WebSocket): Promise<void> {
  return ws.readyState === WebSocket.CLOSED
    ? Promise.resolve()
    : new Promise((resolve) => ws.once("close", () => resolve()));
}

function toBuffer(data: RawData): Buffer {
  if (Buffer.isBuffer(data)) return data;
  if (Array.isArray(data)) return Buffer.concat(data);
  return Buffer.from(data);
}

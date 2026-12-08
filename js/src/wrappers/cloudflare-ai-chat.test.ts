import { afterEach, describe, expect, it, vi } from "vite-plus/test";

const { invoke } = vi.hoisted(() => ({
  invoke: vi.fn(
    (
      target: (...args: any[]) => any,
      receiver: unknown,
      args: unknown[],
      _additional?: unknown,
    ) => Reflect.apply(target, receiver, args),
  ),
}));
vi.mock("../global-instrumentation-hooks", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../global-instrumentation-hooks")>()),
  newGlobalInvocationHook: vi.fn(() => ({
    invoke,
    intercept: vi.fn(() => vi.fn()),
  })),
}));

import { wrapCloudflareAIChat } from "./cloudflare-ai-chat";

describe("wrapCloudflareAIChat", () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  it("returns unsupported modules unchanged", () => {
    const module = { useAgentChat: () => undefined };
    expect(wrapCloudflareAIChat(module)).toBe(module);
  });

  it("wraps complete chat turns without changing subclass behavior", async () => {
    class AIChatAgent {
      static kind = "ai-chat";
      #secret = "private-value";
      messages = [
        { id: "user-1", role: "user", parts: [{ type: "text", text: "hi" }] },
      ];

      async _runExclusiveChatTurn(
        requestId: string,
        callback: () => Promise<unknown>,
      ) {
        return { requestId, value: await callback() };
      }

      onChatResponse() {}

      readSecret() {
        return this.#secret;
      }
    }

    const module = wrapCloudflareAIChat({ AIChatAgent, untouched: "value" });
    class ChatAgent extends module.AIChatAgent {
      onChatResponse = () => "field-hook";
    }

    const agent = new ChatAgent();
    const result = await agent._runExclusiveChatTurn("request-1", async () =>
      agent.readSecret(),
    );

    expect(result).toEqual({ requestId: "request-1", value: "private-value" });
    expect(agent).toBeInstanceOf(AIChatAgent);
    expect(agent.onChatResponse()).toBe("field-hook");
    expect(module.AIChatAgent.kind).toBe("ai-chat");
    expect(module.untouched).toBe("value");
    expect(invoke).toHaveBeenCalledTimes(1);
    expect({
      self: invoke.mock.calls[0]?.[1],
      arguments: invoke.mock.calls[0]?.[2],
    }).toMatchObject({
      arguments: ["request-1", expect.any(Function)],
      self: agent,
    });
  });

  it("wraps queued host turns, including onChatMessage class fields", async () => {
    const response = new Response("reply");
    // Mirrors 0.12.4: the base constructor hands the turn host a facade that
    // looks up onChatMessage on every call.
    class AIChatAgent {
      _turns: { agent: Record<string, any> };
      constructor() {
        this._turns = {
          agent: {
            self: this,
            onChatMessage: (onFinish: unknown, options: unknown) =>
              this.onChatMessage(onFinish, options),
          },
        };
      }
      onChatMessage(_onFinish: unknown, _options: unknown): Promise<unknown> {
        throw new Error("override onChatMessage");
      }
      onChatResponse() {}
    }
    const wrapped = wrapCloudflareAIChat({ AIChatAgent });
    class ChatAgent extends wrapped.AIChatAgent {
      onChatMessage = async () => response;
    }
    const agent = new ChatAgent();
    const onFinish = async () => {};
    const options = { requestId: "queued-1" };
    await expect(
      agent._turns.agent.onChatMessage(onFinish, options),
    ).resolves.toBe(response);
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(invoke.mock.calls[0]?.[1]).toBe(agent);
    expect(invoke.mock.calls[0]?.[2]).toEqual([onFinish, options]);
  });

  it("preserves errors and does not double-wrap the class", async () => {
    const failure = new Error("turn failed");
    class AIChatAgent {
      async _runExclusiveChatTurn(
        _requestId: string,
        _callback: () => Promise<unknown>,
      ) {
        throw failure;
      }
      onChatResponse() {}
    }

    const wrappedOnce = wrapCloudflareAIChat({ AIChatAgent });
    const WrappedAIChatAgent = wrappedOnce.AIChatAgent;
    const wrappedTwice = wrapCloudflareAIChat(wrappedOnce);
    const agent = new wrappedTwice.AIChatAgent();

    expect(wrappedTwice.AIChatAgent).toBe(WrappedAIChatAgent);
    await expect(
      agent._runExclusiveChatTurn("request-1", async () => {}),
    ).rejects.toBe(failure);
    expect(invoke).toHaveBeenCalledTimes(1);
  });
});

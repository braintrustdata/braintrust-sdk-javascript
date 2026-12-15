// @cloudflare/think types

export type CloudflareThinkMessage = {
  role?: string;
  parts?: unknown[];
  content?: unknown;
};

export type CloudflareThinkTurnInput = {
  continuation?: boolean;
  body?: unknown;
};

export type CloudflareThinkStreamableResult = {
  toUIMessageStream?: (...args: unknown[]) => unknown;
};

export type CloudflareThinkInstance = {
  messages?: CloudflareThinkMessage[];
  _runInferenceLoop?: (
    input: CloudflareThinkTurnInput,
    historyLeafId?: string | null,
  ) => Promise<CloudflareThinkStreamableResult>;
};

export type CloudflareThinkHarnessEvent = {
  type: string;
  operationId: string;
  chunk?: {
    type: string;
    toolCallId: string;
    toolName: string;
    input?: unknown;
    output?: unknown;
    errorText?: string;
    preliminary?: boolean;
  };
};

export type CloudflareThinkHarnessInstance = {
  ctx: { id: { toString(): string } };
  harness: {
    observe(
      listener: (session: string, event: CloudflareThinkHarnessEvent) => void,
    ): unknown;
  };
};

export type CloudflareThinkConstructor = {
  new (...args: unknown[]): CloudflareThinkHarnessInstance;
  prototype: CloudflareThinkInstance & Record<PropertyKey, unknown>;
};

export type CloudflareThinkModule = {
  Think?: CloudflareThinkConstructor;
};

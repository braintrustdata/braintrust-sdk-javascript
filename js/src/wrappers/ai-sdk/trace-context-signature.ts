import iso from "#braintrust-platform";
import { _internalGetGlobalState } from "../../logger/core";

// Trace contexts that applications persist and hand back, such as harness
// continuations and durable workflow runs, are trusted only with a valid
// signature. The payload names its purpose so signatures cannot be reused.

function traceContextSigningSecret(): string | undefined {
  return iso.hmacSha256
    ? _internalGetGlobalState()._internalGetTraceContextSigningSecret()
    : undefined;
}

export function canSignTraceContext(): boolean {
  return !!traceContextSigningSecret();
}

export function signTraceContext(payload: unknown): string | undefined {
  const secret = traceContextSigningSecret();
  return secret ? iso.hmacSha256?.(secret, JSON.stringify(payload)) : undefined;
}

export function hasValidTraceContextSignature(
  payload: unknown,
  signature: string,
): boolean {
  const expected = signTraceContext(payload);
  return !!expected && !!iso.timingSafeEqual?.(signature, expected);
}

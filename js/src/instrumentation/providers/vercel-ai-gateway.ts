import type { VercelGatewayMetadata } from "../../vendor-sdk-types/vercel-ai-gateway";

// Gateway returns decimal strings, including "0" for a free call. A partial
// number must not override registry pricing.
export function vercelGatewayCost(
  cost: unknown,
  marketCost?: unknown,
): number | undefined {
  for (const value of [cost, marketCost]) {
    const amount =
      typeof value === "string" && /^\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(value)
        ? Number(value)
        : value;
    if (typeof amount === "number" && Number.isFinite(amount) && amount >= 0) {
      return amount;
    }
  }
  return undefined;
}

export function isVercelAutoRouted(
  gateway: VercelGatewayMetadata | undefined,
  requestedModel: unknown,
): gateway is VercelGatewayMetadata {
  if (!gateway) return false;
  return (
    gateway.router?.slug === "auto" ||
    (requestedModel === "vercel/auto" &&
      !!gateway.routing &&
      !gateway.router?.slug)
  );
}

// OpenAI and Anthropic compatibility responses carry the same Gateway block
// as the AI SDK, independently of the client's usage object.
export function applyVercelAutoRoutingCost(
  metrics: Record<string, number>,
  gateway: VercelGatewayMetadata | undefined,
  requestedModel: unknown,
): void {
  if (!isVercelAutoRouted(gateway, requestedModel)) return;
  const cost = vercelGatewayCost(gateway.cost, gateway.marketCost);
  if (cost !== undefined) metrics.estimated_cost = cost;
}

/**
 * A routing rule can redirect any requested model to vercel/auto. The
 * requested ID must come from the call, since even originalModelId can be
 * the served model. Never log the candidate list, session IDs or raw attempts.
 * https://vercel.com/docs/ai-gateway/models-and-providers/auto-routing
 */
export function vercelAutoRoutingMetadata(
  gateway: VercelGatewayMetadata | undefined,
  requestedModel: unknown,
): Record<string, unknown> | undefined {
  if (!isVercelAutoRouted(gateway, requestedModel)) return;
  const { router, routing } = gateway;

  const details: Record<string, unknown> = { router: "auto" };
  const provider = routing?.finalProvider || routing?.resolvedProvider;
  if (typeof provider === "string" && provider)
    details.final_provider = provider;
  if (typeof router?.tier === "string") details.tier = router.tier;
  if (typeof router?.decision?.outcome === "string") {
    details.outcome = router.decision.outcome;
  }

  let model = routing?.canonicalSlug;
  const attempts = routing?.modelAttempts;
  if (Array.isArray(attempts)) {
    // The top-level price already includes the decision. Keep this breakdown
    // out of the additive metrics and never attribute the answer to it.
    let decisionCount = 0;
    let decisionCost: number | undefined;
    let targetCount = 0;
    let target: string | undefined;
    for (const attempt of attempts) {
      if (attempt?.role === "decision") {
        decisionCount++;
        decisionCost = vercelGatewayCost(attempt.cost);
      } else if (
        attempt?.success === true &&
        attempt.canonicalSlug !== "vercel/decision"
      ) {
        targetCount++;
        target = attempt.canonicalSlug;
      }
    }
    if (decisionCount === 1 && decisionCost !== undefined) {
      details.decision_cost_usd = decisionCost;
    }
    if (!model && targetCount === 1) model = target;
  }

  const requested =
    typeof requestedModel === "string" ? requestedModel : undefined;
  const served =
    typeof model === "string" && model && model !== "vercel/decision"
      ? model
      : requested;
  return {
    provider: "vercel_ai_gateway",
    ...(requested ? { requested_model: requested } : {}),
    ...(served ? { model: served } : {}),
    gateway: details,
  };
}

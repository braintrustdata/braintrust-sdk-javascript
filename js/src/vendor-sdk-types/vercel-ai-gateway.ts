/** Shared by the AI SDK and Gateway's OpenAI and Anthropic compatibility APIs. */
export interface VercelGatewayMetadata {
  cost?: number | string;
  marketCost?: number | string;
  routing?: {
    canonicalSlug?: string;
    finalProvider?: string;
    resolvedProvider?: string;
    resolvedProviderApiModelId?: string;
    modelAttempts?: Array<{
      role?: string;
      canonicalSlug?: string;
      success?: boolean;
      cost?: number | string;
    }>;
  };
  router?: {
    slug?: string;
    tier?: string;
    decision?: { outcome?: string };
  };
}

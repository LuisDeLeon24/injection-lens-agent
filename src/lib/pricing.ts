export type ModelPrice = {
  model: string;
  promptUsdPerToken: number;
  completionUsdPerToken: number;
  source: string;
};

/** Live OpenRouter list prices fetched 2026-12-29 from https://openrouter.ai/api/v1/models */
export const KNOWN_PRICES: Record<string, ModelPrice> = {
  "google/gemma-4-26b-a4b-it:free": {
    model: "google/gemma-4-26b-a4b-it:free",
    promptUsdPerToken: 0,
    completionUsdPerToken: 0,
    source: "openrouter.ai/api/v1/models",
  },
  "meta-llama/llama-3.1-8b-instruct": {
    model: "meta-llama/llama-3.1-8b-instruct",
    promptUsdPerToken: 0.00000002,
    completionUsdPerToken: 0.00000004,
    source: "openrouter.ai/api/v1/models",
  },
  "mistralai/mistral-nemo": {
    model: "mistralai/mistral-nemo",
    promptUsdPerToken: 0.000000029,
    completionUsdPerToken: 0.00000003,
    source: "openrouter.ai/api/v1/models",
  },
  "google/gemma-3-4b-it": {
    model: "google/gemma-3-4b-it",
    promptUsdPerToken: 0.00000005,
    completionUsdPerToken: 0.0000001,
    source: "openrouter.ai/api/v1/models",
  },
  "openai/gpt-4o-mini": {
    model: "openai/gpt-4o-mini",
    promptUsdPerToken: 0.00000015,
    completionUsdPerToken: 0.0000006,
    source: "openrouter.ai/api/v1/models",
  },
};

export function priceFor(model: string): ModelPrice {
  return (
    KNOWN_PRICES[model] ?? {
      model,
      promptUsdPerToken: 0.00000015,
      completionUsdPerToken: 0.0000006,
      source: "conservative-unknown-model-estimate",
    }
  );
}

export function estimateCostUsd(
  model: string,
  promptTokens: number,
  completionTokens: number,
): number {
  const price = priceFor(model);
  return promptTokens * price.promptUsdPerToken + completionTokens * price.completionUsdPerToken;
}

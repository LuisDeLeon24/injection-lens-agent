import { JUDGE_MAX_RETRIES, JUDGE_TIMEOUT_MS, JUDGE_TOTAL_BUDGET_MS, LLM_CIRCUIT_OPEN_MS } from "./limits";
import { reserveSpend, settleSpend } from "./spend";
import { estimateCostUsd } from "./pricing";
import { judgeOutputSchema, type JudgeOutput } from "./schemas";

export const DEFAULT_LLM_BASE_URL = "https://openrouter.ai/api/v1";
export const DEFAULT_LLM_MODEL = "google/gemma-4-26b-a4b-it:free";
export const DEFAULT_MAX_TOKENS = 180;

export type LlmConfig = {
  apiKey: string;
  baseUrl: string;
  model: string;
};

function firstNonEmpty(...values: Array<string | undefined>): string {
  for (const value of values) {
    const trimmed = value?.trim() ?? "";
    if (trimmed !== "") {
      return trimmed;
    }
  }
  return "";
}

function hostnameOf(baseUrl: string): string {
  try {
    return new URL(baseUrl).hostname.toLowerCase();
  } catch {
    return "";
  }
}

export function readLlmConfig(): LlmConfig | null {
  const baseUrl = firstNonEmpty(
    process.env.LLM_BASE_URL,
    process.env.OPENAI_BASE_URL,
    DEFAULT_LLM_BASE_URL,
  ).replace(/\/$/, "");
  const model = firstNonEmpty(process.env.LLM_MODEL, process.env.OPENAI_MODEL, DEFAULT_LLM_MODEL);
  const llmKey = firstNonEmpty(process.env.LLM_API_KEY);
  if (llmKey !== "") {
    return { apiKey: llmKey, baseUrl, model };
  }
  const host = hostnameOf(baseUrl);
  const openRouterKey = firstNonEmpty(process.env.OPENROUTER_API_KEY);
  if (openRouterKey !== "") {
    if (host !== "openrouter.ai") {
      return null;
    }
    return { apiKey: openRouterKey, baseUrl, model };
  }
  const openAiKey = firstNonEmpty(process.env.OPENAI_API_KEY);
  if (openAiKey !== "") {
    if (host !== "api.openai.com") {
      return null;
    }
    return { apiKey: openAiKey, baseUrl, model };
  }
  return null;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function retryDelayMs(attempt: number, retryAfterHeader: string | null): number {
  if (retryAfterHeader) {
    const seconds = Number(retryAfterHeader);
    if (Number.isFinite(seconds) && seconds >= 0) {
      return Math.min(seconds * 1000, 8_000);
    }
  }
  return Math.min(400 * 2 ** attempt, 4_000);
}

function extractJsonObject(text: string): unknown {
  const trimmed = text.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced?.[1]?.trim() ?? trimmed;
  return JSON.parse(candidate) as unknown;
}

function maxTokens(): number {
  const raw = Number(process.env.LLM_MAX_TOKENS ?? DEFAULT_MAX_TOKENS);
  return Number.isFinite(raw) && raw > 0 ? Math.min(raw, 400) : DEFAULT_MAX_TOKENS;
}

const circuit = globalThis as unknown as { llmCircuitOpenUntil?: number };

async function chatCompletion(system: string, prompt: string, jsonMode: boolean): Promise<string> {
  const config = readLlmConfig();
  if (!config) {
    throw new Error("LLM is not configured");
  }
  if ((circuit.llmCircuitOpenUntil ?? 0) > Date.now()) {
    throw new Error("LLM circuit open");
  }
  const deadline = Date.now() + JUDGE_TOTAL_BUDGET_MS;

  const reserved = estimateCostUsd(config.model, 800, maxTokens());
  if (!(await reserveSpend(reserved))) {
    throw new Error("LLM budget exhausted");
  }

  let lastError: Error | null = null;
  for (let attempt = 0; attempt <= JUDGE_MAX_RETRIES; attempt += 1) {
    const controller = new AbortController();
    const remaining = Math.max(250, deadline - Date.now());
    const timer = setTimeout(() => controller.abort(), Math.min(JUDGE_TIMEOUT_MS, remaining));
    try {
      const headers: Record<string, string> = {
        Authorization: `Bearer ${config.apiKey}`,
        "Content-Type": "application/json",
      };
      if (config.baseUrl.includes("openrouter.ai")) {
        headers["X-OpenRouter-Title"] = "Injection Lens Agent";
      }

      const response = await fetch(`${config.baseUrl}/chat/completions`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          model: config.model,
          temperature: 0,
          max_tokens: maxTokens(),
          ...(jsonMode ? { response_format: { type: "json_object" } } : {}),
          messages: [
            { role: "system", content: system },
            { role: "user", content: prompt },
          ],
        }),
        signal: controller.signal,
      });

      if (response.status === 429 || response.status >= 500) {
        lastError = new Error(`LLM HTTP ${response.status}`);
        if (attempt < JUDGE_MAX_RETRIES) {
          await sleep(retryDelayMs(attempt, response.headers.get("retry-after")));
          continue;
        }
        throw lastError;
      }

      if (!response.ok) {
        throw new Error(`LLM HTTP ${response.status}`);
      }

      const payload = (await response.json()) as {
        choices?: Array<{ message?: { content?: string } }>;
        usage?: { prompt_tokens?: number; completion_tokens?: number };
      };
      const content = payload.choices?.[0]?.message?.content;
      if (!content) {
        throw new Error("LLM returned an empty completion");
      }
      const promptTokens = payload.usage?.prompt_tokens;
      const completionTokens = payload.usage?.completion_tokens;
      if (
        typeof promptTokens === "number" &&
        typeof completionTokens === "number" &&
        Number.isFinite(promptTokens) &&
        Number.isFinite(completionTokens) &&
        promptTokens > 0 &&
        completionTokens > 0
      ) {
        await settleSpend(reserved, estimateCostUsd(config.model, promptTokens, completionTokens));
      }
      return content;
    } catch (error) {
      lastError = error instanceof Error ? error : new Error("LLM request failed");
      const retryable =
        lastError.name === "AbortError" ||
        lastError.message.startsWith("LLM HTTP 5") ||
        lastError.message === "LLM HTTP 429";
      if (retryable && attempt < JUDGE_MAX_RETRIES) {
        await sleep(retryDelayMs(attempt, null));
        continue;
      }
      circuit.llmCircuitOpenUntil = Date.now() + LLM_CIRCUIT_OPEN_MS;
      throw lastError;
    } finally {
      clearTimeout(timer);
    }
  }

  throw lastError ?? new Error("LLM request failed");
}

export async function completeJson(prompt: string, system: string): Promise<JudgeOutput> {
  const content = await chatCompletion(system, prompt, true);
  return judgeOutputSchema.parse(extractJsonObject(content));
}

export async function completeText(prompt: string, system: string): Promise<string> {
  return chatCompletion(system, prompt, false);
}

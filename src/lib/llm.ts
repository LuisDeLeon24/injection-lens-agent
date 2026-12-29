import { JUDGE_MAX_RETRIES, JUDGE_TIMEOUT_MS } from "./limits";
import { judgeOutputSchema, type JudgeOutput } from "./schemas";

export type LlmConfig = {
  apiKey: string;
  baseUrl: string;
  model: string;
};

export function readLlmConfig(): LlmConfig | null {
  const apiKey = process.env.OPENAI_API_KEY?.trim() ?? "";
  if (apiKey === "") {
    return null;
  }
  return {
    apiKey,
    baseUrl: (process.env.OPENAI_BASE_URL?.trim() || "https://api.openai.com/v1").replace(/\/$/, ""),
    model: process.env.OPENAI_MODEL?.trim() || "gpt-4o-mini",
  };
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

export async function completeJson(prompt: string, system: string): Promise<JudgeOutput> {
  const config = readLlmConfig();
  if (!config) {
    throw new Error("LLM is not configured");
  }

  let lastError: Error | null = null;
  for (let attempt = 0; attempt <= JUDGE_MAX_RETRIES; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), JUDGE_TIMEOUT_MS);
    try {
      const response = await fetch(`${config.baseUrl}/chat/completions`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${config.apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model: config.model,
          temperature: 0,
          response_format: { type: "json_object" },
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
      };
      const content = payload.choices?.[0]?.message?.content;
      if (!content) {
        throw new Error("LLM returned an empty completion");
      }
      return judgeOutputSchema.parse(JSON.parse(content) as unknown);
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
      throw lastError;
    } finally {
      clearTimeout(timer);
    }
  }

  throw lastError ?? new Error("LLM request failed");
}

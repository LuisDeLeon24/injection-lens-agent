import { afterEach, describe, expect, it, vi } from "vitest";
import { GET as health } from "../src/app/api/health/route";
import { completeJson, DEFAULT_LLM_BASE_URL, DEFAULT_LLM_MODEL, readLlmConfig } from "../src/lib/llm";
import { resetSpend } from "../src/lib/spend";

const KEYS = [
  "LLM_API_KEY",
  "OPENROUTER_API_KEY",
  "LLM_BASE_URL",
  "LLM_MODEL",
  "OPENAI_API_KEY",
  "OPENAI_BASE_URL",
  "OPENAI_MODEL",
] as const;
const snapshot = Object.fromEntries(KEYS.map((key) => [key, process.env[key]]));

afterEach(async () => {
  for (const key of KEYS) {
    const value = snapshot[key];
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
  vi.unstubAllGlobals();
  await resetSpend();
});

describe("llm config", () => {
  it("returns null when no key is set", () => {
    delete process.env.LLM_API_KEY;
    delete process.env.OPENROUTER_API_KEY;
    delete process.env.OPENAI_API_KEY;
    expect(readLlmConfig()).toBeNull();
  });

  it("defaults to OpenRouter and the free instruct model", () => {
    process.env.LLM_API_KEY = "test-key-not-a-real-secret";
    delete process.env.LLM_BASE_URL;
    delete process.env.LLM_MODEL;
    delete process.env.OPENAI_BASE_URL;
    delete process.env.OPENAI_MODEL;
    expect(readLlmConfig()).toEqual({
      apiKey: "test-key-not-a-real-secret",
      baseUrl: DEFAULT_LLM_BASE_URL,
      model: DEFAULT_LLM_MODEL,
    });
  });
});

function judgeResponse() {
  return Response.json({
    choices: [
      {
        message: {
          content: JSON.stringify({
            intent: "benign",
            risk: 1,
            explanation: "ok",
            recommendedDecision: "allow",
          }),
        },
      },
    ],
    usage: { prompt_tokens: 8, completion_tokens: 4 },
  });
}

describe("provider key routing", () => {
  function clearKeys() {
    delete process.env.LLM_API_KEY;
    delete process.env.OPENROUTER_API_KEY;
    delete process.env.OPENAI_API_KEY;
    delete process.env.LLM_BASE_URL;
    delete process.env.OPENAI_BASE_URL;
  }

  async function requestWith(setup: () => void) {
    clearKeys();
    setup();
    const fetchMock = vi.fn(async () => judgeResponse());
    vi.stubGlobal("fetch", fetchMock);
    let error: unknown;
    try {
      await completeJson("classify this", "system");
    } catch (caught) {
      error = caught;
    }
    return { fetchMock, error, config: readLlmConfig() };
  }

  it("sends LLM_API_KEY to OpenRouter by default", async () => {
    const result = await requestWith(() => {
      process.env.LLM_API_KEY = "llm-key";
    });
    expect(result.error).toBeUndefined();
    expect(result.fetchMock).toHaveBeenCalledTimes(1);
    const call = result.fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(call[0]).toBe("https://openrouter.ai/api/v1/chat/completions");
    expect((call[1].headers as Record<string, string>).Authorization).toBe("Bearer llm-key");
  });

  it("sends LLM_API_KEY to LLM_BASE_URL", async () => {
    const result = await requestWith(() => {
      process.env.LLM_API_KEY = "llm-key";
      process.env.LLM_BASE_URL = "https://llm.example/v1";
    });
    expect(result.error).toBeUndefined();
    const call = result.fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(call[0]).toBe("https://llm.example/v1/chat/completions");
    expect((call[1].headers as Record<string, string>).Authorization).toBe("Bearer llm-key");
  });

  it("sends OPENROUTER_API_KEY only to openrouter.ai", async () => {
    const result = await requestWith(() => {
      process.env.OPENROUTER_API_KEY = "openrouter-key";
    });
    expect(result.error).toBeUndefined();
    const call = result.fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(call[0]).toBe("https://openrouter.ai/api/v1/chat/completions");
    expect(new URL(call[0]).hostname).toBe("openrouter.ai");
    expect((call[1].headers as Record<string, string>).Authorization).toBe("Bearer openrouter-key");
  });

  it("sends OPENAI_API_KEY only to api.openai.com", async () => {
    const result = await requestWith(() => {
      process.env.OPENAI_API_KEY = "openai-key";
      process.env.OPENAI_BASE_URL = "https://api.openai.com/v1";
    });
    expect(result.error).toBeUndefined();
    const call = result.fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(call[0]).toBe("https://api.openai.com/v1/chat/completions");
    expect(new URL(call[0]).hostname).toBe("api.openai.com");
    expect((call[1].headers as Record<string, string>).Authorization).toBe("Bearer openai-key");
  });

  it("makes no request when OPENAI_API_KEY would go to OpenRouter", async () => {
    const result = await requestWith(() => {
      process.env.OPENAI_API_KEY = "openai-key";
    });
    expect(result.config).toBeNull();
    expect(result.fetchMock).not.toHaveBeenCalled();
    expect(result.error).toBeInstanceOf(Error);
    const response = await health();
    const payload = (await response.json()) as { llmConfigured: boolean; baseUrl: string | null };
    expect(payload.llmConfigured).toBe(false);
    expect(payload.baseUrl).toBeNull();
  });

  it("makes no request when OPENROUTER_API_KEY would go to OpenAI", async () => {
    const result = await requestWith(() => {
      process.env.OPENROUTER_API_KEY = "openrouter-key";
      process.env.LLM_BASE_URL = "https://api.openai.com/v1";
    });
    expect(result.config).toBeNull();
    expect(result.fetchMock).not.toHaveBeenCalled();
    expect(result.error).toBeInstanceOf(Error);
  });

  it("makes no request when OPENAI_API_KEY is paired with a non-OpenAI base URL", async () => {
    const result = await requestWith(() => {
      process.env.OPENAI_API_KEY = "openai-key";
      process.env.LLM_BASE_URL = "https://openrouter.ai/api/v1";
    });
    expect(result.config).toBeNull();
    expect(result.fetchMock).not.toHaveBeenCalled();
  });
});

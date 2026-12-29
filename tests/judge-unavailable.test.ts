import { afterEach, describe, expect, it } from "vitest";
import { runJudge } from "../src/lib/judge";
import { readLlmConfig } from "../src/lib/llm";
import type { DetectorResult } from "../src/lib/types";

const KEYS = ["LLM_API_KEY", "OPENROUTER_API_KEY", "OPENAI_API_KEY"] as const;
const snapshot = Object.fromEntries(KEYS.map((key) => [key, process.env[key]]));

afterEach(() => {
  for (const key of KEYS) {
    const value = snapshot[key];
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
});

const uncertain: DetectorResult = {
  findings: [],
  riskScore: 20,
  confidence: "uncertain",
  normalizedPreview: "",
  normalizationSteps: [],
  weakSignals: ["url"],
};

describe("judge unavailable", () => {
  it("reads OPENROUTER_API_KEY when LLM_API_KEY is empty", () => {
    delete process.env.LLM_API_KEY;
    delete process.env.OPENAI_API_KEY;
    delete process.env.LLM_BASE_URL;
    process.env.OPENROUTER_API_KEY = "test-openrouter-key";
    expect(readLlmConfig()?.apiKey).toBe("test-openrouter-key");
  });

  it("does not treat OPENAI_API_KEY as configured for the default OpenRouter URL", () => {
    delete process.env.LLM_API_KEY;
    delete process.env.OPENROUTER_API_KEY;
    delete process.env.LLM_BASE_URL;
    process.env.OPENAI_API_KEY = "test-openai-key";
    expect(readLlmConfig()).toBeNull();
  });

  it("falls back to rules-only without opening the circuit when no key is set", async () => {
    delete process.env.LLM_API_KEY;
    delete process.env.OPENROUTER_API_KEY;
    delete process.env.OPENAI_API_KEY;
    const result = await runJudge("see https://example.com", uncertain, true);
    expect(result.skipped).toBe(true);
    expect(result.skipReason).toBe("llm-unavailable");
    expect(result.explanation).toMatch(/rules \+ local classifier|deterministic/i);
    expect(result.explanation).not.toMatch(/circuit open/i);
  });
});

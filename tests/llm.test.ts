import { afterEach, describe, expect, it } from "vitest";
import { DEFAULT_LLM_BASE_URL, DEFAULT_LLM_MODEL, readLlmConfig } from "../src/lib/llm";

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

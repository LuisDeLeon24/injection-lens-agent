import { createHash } from "node:crypto";
import type { JudgeResult } from "./types";

const cache = globalThis as unknown as { judgeCache?: Map<string, JudgeResult> };

function store(): Map<string, JudgeResult> {
  cache.judgeCache ??= new Map();
  return cache.judgeCache;
}

export function contentHash(content: string): string {
  return createHash("sha256").update(content).digest("hex");
}

export function getCachedJudge(content: string, scope = ""): JudgeResult | null {
  return store().get(contentHash(`${scope}\n${content}`)) ?? null;
}

export function setCachedJudge(content: string, result: JudgeResult, scope = ""): void {
  if (store().size > 500) {
    const oldest = store().keys().next().value;
    if (oldest) {
      store().delete(oldest);
    }
  }
  store().set(contentHash(`${scope}\n${content}`), result);
}

export function clearJudgeCache(): void {
  store().clear();
}

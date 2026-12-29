import { createHash } from "node:crypto";
import { canonicalize } from "../detector/canonicalize";

export function attackSignature(content: string): string {
  const canonical = canonicalize(content).text.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();
  return createHash("sha256").update(canonical).digest("hex");
}

export function scopeKey(scope: string): string {
  return createHash("sha256").update(scope).digest("hex").slice(0, 24);
}

export function sourceHash(source: string): string {
  return createHash("sha256").update(source).digest("hex").slice(0, 16);
}

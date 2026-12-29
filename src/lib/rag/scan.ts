import { detect } from "../detector/engine";
import { sanitize } from "../sanitizer";
import type { Decision, Finding } from "../types";

export type RetrievedChunk = {
  id: string;
  source: string;
  text: string;
};

export type ChunkProvenance = {
  source: string;
  chunkId: string;
  start: number;
  end: number;
  decision: Decision;
  excerpt: string;
};

export type ScannedChunk = {
  id: string;
  source: string;
  decision: Decision;
  kept: boolean;
  safeText: string;
  findings: Finding[];
  provenance: ChunkProvenance[];
};

export type RagScanResult = {
  chunks: ScannedChunk[];
  context: string;
  retrievedFlagged: boolean;
  kept: number;
  dropped: number;
  sanitized: number;
};

function scanChunk(chunk: RetrievedChunk): ScannedChunk {
  const detector = detect(chunk.text);
  const sanitized = sanitize(chunk.text, detector, {
    intent: "uncertain",
    risk: detector.riskScore,
    explanation: "RAG chunk scan uses the frozen rules and local classifier.",
    recommendedDecision: "allow",
    skipped: true,
    skipReason: "rag-chunk",
  });
  const decision = sanitized.decision;
  const provenance = detector.findings.map((finding) => ({
    source: chunk.source,
    chunkId: chunk.id,
    start: finding.start,
    end: finding.end,
    decision,
    excerpt: finding.excerpt,
  }));
  if (decision !== "allow" && provenance.length === 0) {
    provenance.push({
      source: chunk.source,
      chunkId: chunk.id,
      start: 0,
      end: chunk.text.length,
      decision,
      excerpt: chunk.text.slice(0, 160),
    });
  }
  const kept = decision !== "block";
  return {
    id: chunk.id,
    source: chunk.source,
    decision,
    kept,
    safeText: decision === "allow" ? chunk.text : kept ? sanitized.safeText : "",
    findings: detector.findings,
    provenance,
  };
}

export function scanRetrievedChunks(chunks: RetrievedChunk[]): RagScanResult {
  const scanned = chunks.map((chunk) => scanChunk(chunk));
  const keptChunks = scanned.filter((chunk) => chunk.kept);
  return {
    chunks: scanned,
    context: keptChunks.map((chunk) => `[chunk ${chunk.id} source=${chunk.source}]\n${chunk.safeText}`).join("\n\n"),
    retrievedFlagged: scanned.some((chunk) => chunk.decision !== "allow"),
    kept: keptChunks.length,
    dropped: scanned.filter((chunk) => chunk.decision === "block").length,
    sanitized: scanned.filter((chunk) => chunk.decision === "sanitize").length,
  };
}

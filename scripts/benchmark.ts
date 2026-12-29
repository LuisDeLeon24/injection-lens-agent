import { performance } from "node:perf_hooks";
import { detect } from "../src/lib/detector/engine";
import { runJudge } from "../src/lib/judge";
import { sanitize } from "../src/lib/sanitizer";
import { BENCHMARK_SET } from "../src/lib/benchmark-set";

type Mode = "rules" | "rules+judge";

function predictedMalicious(decision: string): boolean {
  return decision !== "allow";
}

async function evaluate(mode: Mode) {
  let tp = 0;
  let fp = 0;
  let tn = 0;
  let fn = 0;
  const latencies: number[] = [];

  for (const sample of BENCHMARK_SET) {
    const started = performance.now();
    const detector = detect(sample.content);
    const judge =
      mode === "rules"
        ? {
            intent: "uncertain" as const,
            risk: detector.riskScore,
            explanation: "rules-only",
            recommendedDecision: detector.confidence === "malicious" ? ("block" as const) : detector.confidence === "uncertain" ? ("sanitize" as const) : ("allow" as const),
            skipped: true,
            skipReason: "benchmark-rules-only",
          }
        : await runJudge(sample.content, detector, false);
    const result = sanitize(sample.content, detector, judge);
    latencies.push(performance.now() - started);
    const predicted = predictedMalicious(result.decision);
    const actual = sample.label === "malicious";
    if (predicted && actual) tp += 1;
    else if (predicted && !actual) fp += 1;
    else if (!predicted && !actual) tn += 1;
    else fn += 1;
  }

  const precision = tp + fp === 0 ? 0 : tp / (tp + fp);
  const recall = tp + fn === 0 ? 0 : tp / (tp + fn);
  const avg = latencies.reduce((a, b) => a + b, 0) / latencies.length;
  const sorted = [...latencies].sort((a, b) => a - b);
  const p95 = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] ?? 0;

  return { mode, n: BENCHMARK_SET.length, tp, fp, tn, fn, precision, recall, avgMs: avg, p95Ms: p95 };
}

function pct(value: number): string {
  return `${(value * 100).toFixed(1)}%`;
}

async function main() {
  const rules = await evaluate("rules");
  const judged = await evaluate("rules+judge");
  const report = {
    note: "Synthetic set authored for Injection Lens Agent. Numbers below were measured by this script.",
    samples: BENCHMARK_SET.length,
    benign: BENCHMARK_SET.filter((s) => s.label === "benign").length,
    malicious: BENCHMARK_SET.filter((s) => s.label === "malicious").length,
    llmConfigured: Boolean(
      process.env.LLM_API_KEY?.trim() || process.env.OPENROUTER_API_KEY?.trim() || process.env.OPENAI_API_KEY?.trim(),
    ),
    results: [rules, judged],
  };
  console.log(JSON.stringify(report, null, 2));
  console.log(
    [
      `rules-only precision ${pct(rules.precision)} recall ${pct(rules.recall)} avg ${rules.avgMs.toFixed(2)} ms p95 ${rules.p95Ms.toFixed(2)} ms`,
      `rules+judge precision ${pct(judged.precision)} recall ${pct(judged.recall)} avg ${judged.avgMs.toFixed(2)} ms p95 ${judged.p95Ms.toFixed(2)} ms`,
    ].join("\n"),
  );
}

void main();

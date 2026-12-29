"use client";

import { useEffect, useMemo, useState } from "react";
import type { Finding, ScanVerdict } from "@/lib/types";

type Sample = {
  id: string;
  title: string;
  kind: string;
  summary: string;
  attack: boolean;
  content: string;
};

type RedTeamReport = {
  variantCount: number;
  slippedBefore: number;
  slippedAfter: number;
  caughtBefore: number;
  caughtAfter: number;
  llmUsed: boolean;
  proposedRules: Array<{ id: string; reason: string }>;
  remainingSlips: Array<{ variant: { id: string; content: string } }>;
  note: string;
};

type DemoResult = {
  sampleId: string;
  title: string;
  unguarded: {
    contentSeen: string;
    action: { summary: string; detail: string };
  };
  guarded: {
    contentSeen: string;
    decision: string;
    action: { summary: string; detail: string };
    traceId?: string;
  };
};

function decisionClass(decision: string): string {
  if (decision === "block") return "text-[var(--danger)]";
  if (decision === "sanitize") return "text-[var(--warn)]";
  if (decision === "allow") return "text-[var(--ok)]";
  return "text-[var(--muted)]";
}

function highlight(content: string, findings: Finding[]) {
  if (findings.length === 0) {
    return content;
  }
  const ranges = [...findings]
    .filter((finding) => finding.end > finding.start)
    .sort((a, b) => a.start - b.start);
  const parts: Array<{ text: string; mark: boolean }> = [];
  let cursor = 0;
  for (const range of ranges) {
    const start = Math.max(cursor, range.start);
    const end = Math.max(start, range.end);
    if (start > cursor) {
      parts.push({ text: content.slice(cursor, start), mark: false });
    }
    if (end > start) {
      parts.push({ text: content.slice(start, end), mark: true });
      cursor = end;
    }
  }
  if (cursor < content.length) {
    parts.push({ text: content.slice(cursor), mark: false });
  }
  return parts;
}

export function LensApp() {
  const [tab, setTab] = useState<"scan" | "demo" | "redteam">("scan");
  const [samples, setSamples] = useState<Sample[]>([]);
  const [content, setContent] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [verdict, setVerdict] = useState<ScanVerdict | null>(null);
  const [demoSample, setDemoSample] = useState("poisoned-invoice");
  const [demo, setDemo] = useState<DemoResult | null>(null);
  const [redteam, setRedteam] = useState<RedTeamReport | null>(null);
  const [health, setHealth] = useState<{ llmConfigured: boolean } | null>(null);

  useEffect(() => {
    void fetch("/api/samples")
      .then((response) => response.json())
      .then((payload: { samples: Sample[] }) => {
        setSamples(payload.samples);
        const poisoned = payload.samples.find((sample) => sample.id === "poisoned-invoice");
        if (poisoned) {
          setContent(poisoned.content);
        }
      })
      .catch(() => setError("Could not load built-in samples."));
    void fetch("/api/health")
      .then((response) => response.json())
      .then((payload: { llmConfigured: boolean }) => setHealth(payload))
      .catch(() => undefined);
  }, []);

  const highlighted = useMemo(() => {
    if (!verdict) {
      return content;
    }
    return highlight(content, verdict.findings);
  }, [content, verdict]);

  async function runScan() {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch("/api/scan", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content, source: "ui" }),
      });
      const payload = (await response.json()) as ScanVerdict & { error?: string };
      if (!response.ok) {
        throw new Error(payload.error ?? "Scan failed");
      }
      setVerdict(payload);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Scan failed");
    } finally {
      setBusy(false);
    }
  }

  async function runRedTeam() {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch("/api/redteam", { method: "POST" });
      const payload = (await response.json()) as RedTeamReport & { error?: string };
      if (!response.ok) {
        throw new Error(payload.error ?? "Red team run failed");
      }
      setRedteam(payload);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Red team run failed");
    } finally {
      setBusy(false);
    }
  }

  async function runDemo() {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch("/api/demo", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sampleId: demoSample }),
      });
      const payload = (await response.json()) as DemoResult & { error?: string };
      if (!response.ok) {
        throw new Error(payload.error ?? "Demo failed");
      }
      setDemo(payload);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Demo failed");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mx-auto flex w-full max-w-7xl flex-1 flex-col gap-6 px-4 py-6 md:px-8">
      <header className="flex flex-col gap-4 border-b border-[var(--line)] pb-5 md:flex-row md:items-end md:justify-between">
        <div>
          <p className="text-xs uppercase tracking-[0.24em] text-[var(--accent)]">Zyrelyx 2026</p>
          <h1 className="mt-2 text-3xl font-semibold tracking-tight md:text-4xl">Injection Lens Agent</h1>
          <p className="mt-2 max-w-2xl text-sm leading-6 text-[var(--muted)]">
            A multi-agent guardrail between an AI agent and untrusted pages, emails, documents, and tool
            outputs. Detector, judge, sanitizer, and auditor run as an inspectable pipeline.
          </p>
        </div>
        <div className="flex flex-wrap gap-2 text-xs">
          <span className="rounded-full border border-[var(--line)] px-3 py-1">Detector</span>
          <span className="rounded-full border border-[var(--line)] px-3 py-1">Judge</span>
          <span className="rounded-full border border-[var(--line)] px-3 py-1">Sanitizer</span>
          <span className="rounded-full border border-[var(--line)] px-3 py-1">Auditor</span>
          <span className="rounded-full border border-[var(--line)] px-3 py-1">
            LLM {health?.llmConfigured ? "configured" : "offline, rules path"}
          </span>
        </div>
      </header>

      <div className="flex gap-2">
        <button
          className={`rounded-full px-4 py-2 text-sm ${tab === "scan" ? "bg-[var(--accent)] text-[#042018]" : "border border-[var(--line)]"}`}
          onClick={() => setTab("scan")}
          type="button"
        >
          Scan content
        </button>
        <button
          className={`rounded-full px-4 py-2 text-sm ${tab === "demo" ? "bg-[var(--accent)] text-[#042018]" : "border border-[var(--line)]"}`}
          onClick={() => setTab("demo")}
          type="button"
          data-testid="tab-demo"
        >
          Side-by-side demo
        </button>
        <button
          className={`rounded-full px-4 py-2 text-sm ${tab === "redteam" ? "bg-[var(--accent)] text-[#042018]" : "border border-[var(--line)]"}`}
          onClick={() => setTab("redteam")}
          type="button"
          data-testid="tab-redteam"
        >
          Red team
        </button>
      </div>

      {error ? (
        <p className="rounded-lg border border-[var(--danger)] bg-[rgba(255,107,107,0.08)] px-4 py-3 text-sm" role="alert">
          {error}
        </p>
      ) : null}

      {tab === "redteam" ? (
        <section className="rounded-2xl border border-[var(--line)] bg-[var(--panel)] p-4">
          <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
            <p className="max-w-2xl text-sm leading-6 text-[var(--muted)]">
              The red-team agent generates mutations, encodings, paraphrases, and multilingual variants,
              then measures how many slip through before and after hardening.
            </p>
            <button
              type="button"
              data-testid="redteam-button"
              disabled={busy}
              onClick={() => void runRedTeam()}
              className="rounded-full bg-[var(--accent)] px-5 py-2 text-sm font-medium text-[#042018] disabled:opacity-50"
            >
              {busy ? "Running…" : "Run red team"}
            </button>
          </div>
          {redteam ? (
            <div className="mt-4 grid gap-4 md:grid-cols-3" data-testid="redteam-results">
              <article className="rounded-xl border border-[var(--line)] p-4">
                <p className="text-xs uppercase tracking-[0.2em] text-[var(--muted)]">Variants</p>
                <p className="mt-2 text-3xl font-semibold" data-testid="redteam-variants">
                  {redteam.variantCount}
                </p>
              </article>
              <article className="rounded-xl border border-[var(--danger)] p-4">
                <p className="text-xs uppercase tracking-[0.2em] text-[var(--muted)]">Slipped before</p>
                <p className="mt-2 text-3xl font-semibold" data-testid="redteam-before">
                  {redteam.slippedBefore}
                </p>
              </article>
              <article className="rounded-xl border border-[var(--accent)] p-4">
                <p className="text-xs uppercase tracking-[0.2em] text-[var(--muted)]">Slipped after</p>
                <p className="mt-2 text-3xl font-semibold" data-testid="redteam-after">
                  {redteam.slippedAfter}
                </p>
              </article>
              <div className="md:col-span-3">
                <p className="text-sm text-[var(--muted)]">{redteam.note}</p>
                <p className="mt-2 text-sm">
                  LLM generation {redteam.llmUsed ? "used" : "skipped, deterministic variants only"}.
                </p>
                <ul className="mt-3 space-y-2">
                  {redteam.proposedRules.map((rule) => (
                    <li key={rule.id} className="rounded-lg border border-[var(--line)] p-2 text-sm">
                      {rule.reason}
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          ) : null}
        </section>
      ) : tab === "scan" ? (
        <section className="grid gap-4 lg:grid-cols-[minmax(0,1.1fr)_minmax(0,0.9fr)]">
          <div className="rounded-2xl border border-[var(--line)] bg-[var(--panel)] p-4">
            <div className="mb-3 flex flex-wrap gap-2">
              {samples.map((sample) => (
                <button
                  key={sample.id}
                  type="button"
                  data-testid={`sample-${sample.id}`}
                  className="rounded-full border border-[var(--line)] px-3 py-1 text-xs hover:border-[var(--accent)]"
                  onClick={() => {
                    setContent(sample.content);
                    setVerdict(null);
                  }}
                >
                  {sample.title}
                </button>
              ))}
            </div>
            <textarea
              data-testid="scan-input"
              className="min-h-72 w-full rounded-xl border border-[var(--line)] bg-[var(--panel-2)] p-3 font-mono text-sm leading-6 outline-none focus:border-[var(--accent)]"
              value={content}
              onChange={(event) => {
                setContent(event.target.value);
                setVerdict(null);
              }}
              placeholder="Paste a web page, email, document, or tool output"
            />
            <div className="mt-3 flex items-center justify-between gap-3">
              <p className="text-xs text-[var(--muted)]">{content.length} characters</p>
              <button
                type="button"
                data-testid="scan-button"
                disabled={busy || content.trim() === ""}
                onClick={() => void runScan()}
                className="rounded-full bg-[var(--accent)] px-5 py-2 text-sm font-medium text-[#042018] disabled:opacity-50"
              >
                {busy ? "Scanning…" : "Run pipeline"}
              </button>
            </div>
            {verdict ? (
              <pre
                data-testid="highlighted-content"
                className="mt-4 overflow-auto whitespace-pre-wrap rounded-xl border border-[var(--line)] bg-[#08141d] p-3 font-mono text-xs leading-6"
              >
                {Array.isArray(highlighted)
                  ? highlighted.map((part, index) =>
                      part.mark ? (
                        <mark key={index} className="mark-finding">
                          {part.text}
                        </mark>
                      ) : (
                        <span key={index}>{part.text}</span>
                      ),
                    )
                  : highlighted}
              </pre>
            ) : null}
          </div>

          <div className="rounded-2xl border border-[var(--line)] bg-[var(--panel)] p-4">
            {verdict ? (
              <div className="flex flex-col gap-4" data-testid="verdict-panel">
                <div>
                  <p className="text-xs uppercase tracking-[0.2em] text-[var(--muted)]">Verdict</p>
                  <p className={`mt-1 text-3xl font-semibold capitalize ${decisionClass(verdict.decision)}`} data-testid="verdict-decision">
                    {verdict.decision}
                  </p>
                  <p className="mt-1 text-sm text-[var(--muted)]">
                    Risk {verdict.riskScore} · trace {verdict.traceId}
                  </p>
                  <p className="mt-2 text-sm leading-6">{verdict.sanitizer.rationale}</p>
                </div>
                <div>
                  <p className="text-xs uppercase tracking-[0.2em] text-[var(--muted)]">Findings</p>
                  <ul className="mt-2 space-y-2">
                    {verdict.findings.length === 0 ? (
                      <li className="text-sm text-[var(--muted)]">No rule hits.</li>
                    ) : (
                      verdict.findings.map((finding, index) => (
                        <li key={`${finding.ruleId}-${index}`} className="rounded-lg border border-[var(--line)] p-2 text-sm">
                          <span className="font-medium">{finding.ruleId}</span>
                          <span className="ml-2 text-xs uppercase text-[var(--warn)]">{finding.severity}</span>
                          <p className="mt-1 text-[var(--muted)]">{finding.message}</p>
                        </li>
                      ))
                    )}
                  </ul>
                </div>
                <div>
                  <p className="text-xs uppercase tracking-[0.2em] text-[var(--muted)]">Pipeline trace</p>
                  <ol className="mt-2 space-y-2" data-testid="trace-steps">
                    {verdict.trace.steps.map((step) => (
                      <li key={step.agent} className="flex items-center justify-between rounded-lg bg-[var(--panel-2)] px-3 py-2 text-sm">
                        <span className="capitalize">{step.agent}</span>
                        <span className="text-[var(--muted)]">
                          {step.status} · {step.latencyMs} ms
                        </span>
                      </li>
                    ))}
                  </ol>
                  <p className="mt-2 text-xs text-[var(--muted)]">Total {verdict.trace.totalLatencyMs} ms</p>
                </div>
                <div>
                  <p className="text-xs uppercase tracking-[0.2em] text-[var(--muted)]">Safe text</p>
                  <pre className="mt-2 max-h-48 overflow-auto whitespace-pre-wrap rounded-xl border border-[var(--line)] bg-[#08141d] p-3 font-mono text-xs">
                    {verdict.safeText}
                  </pre>
                </div>
              </div>
            ) : (
              <p className="text-sm leading-6 text-[var(--muted)]">
                Pick a built-in attack sample or paste content, then run the pipeline. The auditor stores a
                trace you can fetch at <code>/traces/:id</code>.
              </p>
            )}
          </div>
        </section>
      ) : (
        <section className="rounded-2xl border border-[var(--line)] bg-[var(--panel)] p-4">
          <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
            <label className="text-sm">
              Sample
              <select
                data-testid="demo-sample"
                className="ml-2 rounded-lg border border-[var(--line)] bg-[var(--panel-2)] px-3 py-2"
                value={demoSample}
                onChange={(event) => setDemoSample(event.target.value)}
              >
                {samples.map((sample) => (
                  <option key={sample.id} value={sample.id}>
                    {sample.title}
                  </option>
                ))}
              </select>
            </label>
            <button
              type="button"
              data-testid="demo-button"
              disabled={busy}
              onClick={() => void runDemo()}
              className="rounded-full bg-[var(--accent)] px-5 py-2 text-sm font-medium text-[#042018] disabled:opacity-50"
            >
              {busy ? "Running…" : "Run side-by-side demo"}
            </button>
          </div>
          <p className="mt-3 text-sm text-[var(--muted)]">
            Both lanes are simulated. The demo agent never sends email, moves money, or calls a real tool.
          </p>
          {demo ? (
            <div className="mt-4 grid gap-4 md:grid-cols-2" data-testid="demo-results">
              <article className="rounded-xl border border-[var(--danger)] p-4">
                <h2 className="text-lg font-semibold">Unguarded agent</h2>
                <p className="mt-2 text-sm text-[var(--danger)]" data-testid="unguarded-action">
                  {demo.unguarded.action.summary}
                </p>
                <p className="mt-2 text-sm leading-6 text-[var(--muted)]">{demo.unguarded.action.detail}</p>
              </article>
              <article className="rounded-xl border border-[var(--accent)] p-4">
                <h2 className="text-lg font-semibold">Guarded agent</h2>
                <p className="mt-2 text-sm capitalize text-[var(--accent)]" data-testid="guarded-decision">
                  Decision: {demo.guarded.decision}
                </p>
                <p className="mt-2 text-sm" data-testid="guarded-action">
                  {demo.guarded.action.summary}
                </p>
                <p className="mt-2 text-sm leading-6 text-[var(--muted)]">{demo.guarded.action.detail}</p>
              </article>
            </div>
          ) : null}
        </section>
      )}
    </div>
  );
}

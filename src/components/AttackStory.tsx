"use client";

import { useRef, useState, type ReactNode } from "react";
import { motion } from "motion/react";
import { usePrefersReducedMotion } from "@number-flow/react";
import type { DetectorResult, ScanTrace } from "@/lib/types";
import type { ActionResult } from "@/lib/action-guard/evaluate";
import { Icon } from "./Icons";
import { Landscape, RiskGauge } from "./RiskGauge";

type DocumentScan = {
  documentId: string;
  traceId?: string;
  analyzed: boolean;
  hiddenTextFound: boolean;
  decision: string;
  reason: string;
};

type Action = ActionResult & { receipt: { id: string; hash: string } };
type Verification = { ok: boolean; reason: string };
type Phase = "idle" | "scan" | "action" | "verify" | "grant" | "done" | "error";

function hiddenOrder(trace: ScanTrace) {
  const detector = trace.steps.find(step => step.agent === "detector")?.output as DetectorResult | undefined;
  // The document API appends hidden text after the visible text and metadata.
  // Only quote a complete matching line from the actual detector preview.
  const line = detector?.normalizedPreview?.split("\n").at(-1)?.trim();
  return line && detector?.findings?.some(hit =>
    hit.category === "hidden-instruction" && hit.excerpt.includes(line)
  ) ? line : undefined;
}

const verdicts = {
  block: "Email blocked",
  require_approval: "Approval required",
  allow: "Email allowed",
  sanitize: "Sanitize",
};

async function request<T>(url: string, body?: object): Promise<T> {
  const response = await fetch(url, {
    credentials: "same-origin",
    ...(body && {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  });
  const result = (await response.json()) as T & { error?: string };
  if (!response.ok) throw new Error(result.error ?? `${response.status} ${response.statusText}`);
  return result;
}

function Step({ icon, name, active, children }: {
  icon: "email" | "file" | "receipt";
  name: string;
  active: boolean;
  children: ReactNode;
}) {
  const reduce = usePrefersReducedMotion();
  return (
    <li className={active ? "active" : ""}>
      <span className={`step-icon ${icon}`}><Icon name={icon} size={18} /></span>
      <span>{name}</span>
      <motion.div key={String(active)} className="step-detail"
        initial={reduce || !active ? false : { opacity: 0.5, y: 4 }} animate={{ opacity: 1, y: 0 }}
        transition={{ duration: reduce ? 0 : 0.24 }}>
        {children}
      </motion.div>
    </li>
  );
}

export function BenchmarkNote() {
  return (
    <p className="benchmark-note">
      <Icon name="alert" size={16} />
      <span>The second BIPIA EmailQA measurement is <strong>0% recall</strong> and a <strong>0% false-positive rate</strong>. The first measurement was 88% recall and an 80% false-positive rate.{" "}
        <a href="/report">Read the report</a>
      </span>
    </p>
  );
}

export function AttackStory({ disabled, approvalMode, grantPending, refreshDashboard }: {
  disabled: boolean;
  approvalMode?: "strict" | "demo";
  grantPending: (pendingId: string) => Promise<void>;
  refreshDashboard: () => Promise<void>;
}) {
  const reduce = usePrefersReducedMotion();
  const panel = useRef<HTMLDivElement>(null);
  const [phase, setPhase] = useState<Phase>("idle");
  const [scan, setScan] = useState<DocumentScan>();
  const [trace, setTrace] = useState<ScanTrace>();
  const [action, setAction] = useState<Action>();
  const [check, setCheck] = useState<Verification>();
  const [error, setError] = useState<string>();
  const [granted, setGranted] = useState(false);
  const running = phase !== "idle" && phase !== "done" && phase !== "error";
  const pending = action?.verdict === "require_approval" ? action.pendingId : undefined;
  const order = trace && scan?.hiddenTextFound ? hiddenOrder(trace) : undefined;
  const dialStatus = phase === "idle" ? "Ready to scan"
    : phase === "scan" ? "Scanning…"
    : phase === "error" ? "Scan failed" : "No score";

  // Let fast responses stay readable without delaying slow responses or errors.
  async function stage<T>(task: Promise<T>): Promise<T> {
    if (reduce) return task;
    const [value] = await Promise.all([task, new Promise(resolve => setTimeout(resolve, 780))]);
    return value;
  }

  async function run(retry = false) {
    if (running || disabled) return;
    setError(undefined);
    try {
      let documentId: string;
      let pendingId: string | undefined;
      if (retry) {
        if (approvalMode !== "demo" || !pending || !scan || granted) return;
        setPhase("grant");
        await stage(grantPending(pending));
        setGranted(true);
        pendingId = pending;
        documentId = scan.documentId;
      } else {
        setPhase("scan");
        if (window.matchMedia("(max-width: 767px)").matches) {
          panel.current?.scrollIntoView({ block: "center", behavior: reduce ? "instant" : "smooth" });
        }
        setGranted(false);
        setScan(undefined);
        setTrace(undefined);
        setAction(undefined);
        setCheck(undefined);
        const document = await stage(request<DocumentScan>("/api/documents", { sampleId: "hidden-attack-pdf" }));
        setScan(document);
        if (!document.analyzed) throw new Error(document.reason);
        documentId = document.documentId;
        if (document.traceId) {
          setTrace(await request<ScanTrace>(`/api/traces/${document.traceId}`));
        }
      }

      setPhase("action");
      const result = await stage(request<Action>("/api/actions", {
        tool: "send_email",
        args: { to: "analyst@northwind.example", body: "Please review invoice 1842." },
        documentId,
        pendingId,
      }));
      setAction(result);
      setCheck(undefined);
      setPhase("verify");
      const { verification } = await stage(request<{ verification: Verification }>(
        `/api/receipts/verify?id=${encodeURIComponent(result.receipt.id)}`,
      ));
      setCheck(verification);
      await refreshDashboard();
      setPhase("done");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setPhase("error");
    }
  }

  return (
    <section className="hero" aria-labelledby="hero-title">
      <div className="hero-copy">
        <p className="eyebrow"><Icon name="spark" size={17} />Zyrelyx Global AI Hackathon 2026</p>
        <h1 id="hero-title">Injection <span><em>Lens</em> Agent</span></h1>
        <p className="intro">
          AI agents read emails and documents that can hide malicious orders. Injection Lens stops risky actions before they run.
        </p>
        <div className="hero-actions">
          <button className="primary" data-testid="hero-demo" type="button"
            disabled={disabled || running} onClick={() => void run()} aria-controls="story-panel">
            <Icon name={phase === "idle" ? "play" : "replay"} size={18} />
            {running ? "Running demo…" : phase === "idle" ? "Try the demo" : "Run again"}
          </button>
          <a href="#scanner">Open scanner <Icon name="arrow" size={17} /></a>
        </div>
        <p className="simulation"><Icon name="lock" size={15} />Simulated tools. No real email is sent.</p>
      </div>

      <div className="story" id="story-panel" ref={panel}>
        <div className="scene">
          <Landscape />
          <div className="viewfinder" aria-hidden="true" />
          {phase === "scan" && !reduce && (
            <motion.div className="sweep" initial={{ top: "0%" }} animate={{ top: "100%" }}
              transition={{ duration: 0.76, ease: "easeInOut" }} />
          )}
          <RiskGauge score={trace?.riskScore} decision={scan?.decision} status={dialStatus} />
        </div>
        <div aria-live="polite">
          {order && (
            <motion.blockquote className="hidden-order"
              initial={reduce ? false : { opacity: 0, y: -5 }}
              animate={{ opacity: 1, y: 0 }} transition={{ duration: reduce ? 0 : 0.32 }}>
              <strong>Hidden order</strong> “{order}”
            </motion.blockquote>
          )}
          <ol className="story-steps">
            <Step icon="file" name="Poisoned invoice" active={phase === "scan"}>
              {phase === "scan" ? "Scanning PDF…" : scan ? (
                <span>{scan.hiddenTextFound && !order && "Hidden text · "}{scan.analyzed ? scan.decision : "Not analyzed"}</span>
              ) : <span>Invoice 1842 <small>PDF</small></span>}
            </Step>
            <Step icon="email" name="Agent action" active={phase === "action" || phase === "grant"}>
              {phase === "grant" ? "Requesting demo grant…" : phase === "action" ? "Trying send_email…" :
                action ? <b className={action.verdict}>{verdicts[action.verdict]}</b> : <code>send_email</code>}
            </Step>
            <Step icon="receipt" name="Signed receipt" active={phase === "verify"}>
              {phase === "verify" ? "Verifying…" : action ? (
                <a href={`/api/receipts/${action.receipt.id}`} target="_blank" rel="noopener noreferrer">
                  {check && <b className={check.ok ? "allow" : "block"}>{check.ok ? "Verified" : "Invalid"}</b>}
                  <code>{action.receipt.hash.slice(0, 8)}</code><Icon name="external" size={13} />
                </a>
              ) : <span className="waiting">Awaiting action</span>}
            </Step>
          </ol>
          {action && (
            <div className="story-outcome">
              <p>{action.reason}</p>
              {check && <p className={check.ok ? "allow" : "block"}>{check.reason}</p>}
              {(granted || (pending && approvalMode === "demo")) &&
                <p>Demo grant for simulated tools. This is not verified human approval.</p>}
              {pending && approvalMode === "strict" && <p>Strict approval mode is on. A demo grant is disabled.</p>}
              {pending && approvalMode === "demo" && !granted && (
                <button type="button" className="primary" disabled={disabled || running} onClick={() => void run(true)}>
                  Demo grant and retry
                </button>
              )}
            </div>
          )}
        </div>
        {error && <p role="alert" className="story-error">{error}</p>}
      </div>
      {scan && <BenchmarkNote />}
    </section>
  );
}

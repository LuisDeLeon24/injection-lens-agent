import { createHash, randomUUID } from "node:crypto";
import { loadPolicy } from "./policy";
import { loadIncident, persistIncident, persistenceMode } from "./persist";
import { getStoredReceipt, listStoredReceipts, verifyReceipt } from "./receipts";
import { deliverIncidentWebhook } from "./incident-webhook";
import type { Finding } from "./types";

export type IncidentVerdict = "block" | "require_approval";

export type IncidentFinding = {
  ruleId: string;
  category: string;
  severity: string;
  hash: string;
};

export type Incident = {
  id: string;
  createdAt: string;
  sessionKey: string;
  verdict: IncidentVerdict;
  reason: string;
  tool: string;
  contentDecision: string;
  decidedBy: string;
  policyVersion: string;
  policyHash: string;
  policySource: "file" | "default";
  traceId: string;
  receiptIds: string[];
  contentChars: number;
  contentSha256: string;
  findings: IncidentFinding[];
  suggestedResponse: string;
};

export type IncidentExport = {
  id: string;
  createdAt: string;
  whatHappened: string;
  decidedBy: string;
  verdict: IncidentVerdict;
  reason: string;
  tool: string;
  contentDecision: string;
  policyVersion: string;
  policyHash: string;
  policySource: "file" | "default";
  traceId: string;
  contentChars: number;
  contentSha256: string;
  findings: IncidentFinding[];
  receipts: Array<{ id: string; kind: string; decision: string; verification: { ok: boolean; reason: string } }>;
  suggestedResponse: string;
};

const state = globalThis as unknown as { incidents?: Map<string, Incident> };

function memory(): Map<string, Incident> {
  state.incidents ??= new Map();
  return state.incidents;
}

export function resetIncidents(): void {
  state.incidents = new Map();
}

function heldVerdict(verdict: string): verdict is IncidentVerdict {
  return verdict === "block" || verdict === "require_approval";
}

function suggestedResponse(verdict: IncidentVerdict): string {
  if (verdict === "require_approval") {
    return "Hold the tool. A human must review this incident before any grant. Do not treat a client claim as approval.";
  }
  return "Do not run the tool. Keep the linked receipts and review the finding categories before any retry.";
}

function decidedBy(contentDecision: string, findings: Finding[]): string {
  if (findings.length > 0) {
    return "detector+action-guard";
  }
  if (contentDecision === "sanitize" || contentDecision === "block") {
    return "classifier+action-guard";
  }
  return "action-guard";
}

export async function openIncident(input: {
  sessionKey: string;
  verdict: string;
  reason: string;
  tool: string;
  contentDecision: string;
  content: string;
  findings: Finding[];
  traceId: string;
  receiptId: string;
  notify?: boolean;
}): Promise<Incident | null> {
  if (!heldVerdict(input.verdict)) {
    return null;
  }
  const policy = loadPolicy();
  const receiptIds = [input.receiptId];
  if (input.traceId !== "") {
    const receipts = await listStoredReceipts();
    for (const receipt of receipts) {
      if (receipt.kind === "scan" && receipt.subjectId === input.traceId && receipt.sessionKey === input.sessionKey) {
        receiptIds.push(receipt.id);
      }
    }
  }
  const incident: Incident = {
    id: randomUUID(),
    createdAt: new Date().toISOString(),
    sessionKey: input.sessionKey,
    verdict: input.verdict,
    reason: input.reason,
    tool: input.tool,
    contentDecision: input.contentDecision,
    decidedBy: decidedBy(input.contentDecision, input.findings),
    policyVersion: policy.version,
    policyHash: policy.hash,
    policySource: policy.source,
    traceId: input.traceId,
    receiptIds: [...new Set(receiptIds)],
    contentChars: input.content.length,
    contentSha256: createHash("sha256").update(input.content).digest("hex"),
    findings: input.findings.map((finding) => ({
      ruleId: finding.ruleId,
      category: finding.category,
      severity: finding.severity,
      hash: createHash("sha256").update(finding.excerpt).digest("hex"),
    })),
    suggestedResponse: suggestedResponse(input.verdict),
  };
  memory().set(incident.id, incident);
  if (persistenceMode() !== "memory") {
    await persistIncident(incident);
  }
  if (input.notify !== false) {
    try {
      await deliverIncidentWebhook(await exportIncident(incident));
    } catch (error) {
      console.error("incident webhook failed", error);
    }
  }
  return incident;
}

export async function loadOwnedIncident(id: string, sessionKey: string): Promise<Incident | null> {
  const local = memory().get(id);
  if (local) {
    return local.sessionKey === sessionKey ? local : null;
  }
  if (persistenceMode() === "memory") {
    return null;
  }
  const stored = await loadIncident(id);
  if (!stored || stored.sessionKey !== sessionKey) {
    return null;
  }
  memory().set(stored.id, stored);
  return stored;
}

export async function exportIncident(incident: Incident): Promise<IncidentExport> {
  const receipts = [];
  for (const id of incident.receiptIds) {
    const receipt = await getStoredReceipt(id);
    if (!receipt || receipt.sessionKey !== incident.sessionKey) {
      receipts.push({
        id,
        kind: "missing",
        decision: "missing",
        verification: { ok: false, reason: "Receipt was not found for this session." },
      });
      continue;
    }
    receipts.push({
      id: receipt.id,
      kind: receipt.kind,
      decision: receipt.decision,
      verification: verifyReceipt(receipt),
    });
  }
  return {
    id: incident.id,
    createdAt: incident.createdAt,
    whatHappened: `${incident.tool} was ${incident.verdict === "require_approval" ? "held for approval" : "blocked"}. ${incident.reason}`,
    decidedBy: incident.decidedBy,
    verdict: incident.verdict,
    reason: incident.reason,
    tool: incident.tool,
    contentDecision: incident.contentDecision,
    policyVersion: incident.policyVersion,
    policyHash: incident.policyHash,
    policySource: incident.policySource,
    traceId: incident.traceId,
    contentChars: incident.contentChars,
    contentSha256: incident.contentSha256,
    findings: incident.findings.map((finding) => {
      const legacy = finding as IncidentFinding & { excerpt?: string; message?: string };
      return {
        ruleId: legacy.ruleId || "unknown",
        category: legacy.category || "unknown",
        severity: legacy.severity || "unknown",
        hash: legacy.hash || "unavailable",
      };
    }),
    receipts,
    suggestedResponse: incident.suggestedResponse,
  };
}

function escapeMarkdown(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/[\\`*_{}[\]()#+\-.!|]/g, "\\$&");
}

export function incidentMarkdown(report: IncidentExport): string {
  const findings =
    report.findings.length === 0
      ? "- none"
      : report.findings
          .map(
            (finding) =>
              `- ${escapeMarkdown(finding.ruleId || "unknown")} (${escapeMarkdown(finding.category || "unknown")}, ${escapeMarkdown(finding.severity || "unknown")}): ${finding.hash || "unavailable"}`,
          )
          .join("\n");
  const receipts = report.receipts
    .map(
      (receipt) =>
        `- ${escapeMarkdown(receipt.id)} ${escapeMarkdown(receipt.kind)} ${escapeMarkdown(receipt.decision)}: ${receipt.verification.ok ? "ok" : "failed"} (${escapeMarkdown(receipt.verification.reason)})`,
    )
    .join("\n");
  return [
    `# Incident ${escapeMarkdown(report.id)}`,
    "",
    "## What happened",
    escapeMarkdown(report.whatHappened),
    "",
    "## Decision",
    `- Layer: ${escapeMarkdown(report.decidedBy)}`,
    `- Verdict: ${escapeMarkdown(report.verdict)}`,
    `- Content decision: ${escapeMarkdown(report.contentDecision)}`,
    `- Tool: ${escapeMarkdown(report.tool)}`,
    `- Policy version: ${escapeMarkdown(report.policyVersion)}`,
    `- Policy hash: ${escapeMarkdown(report.policyHash)}`,
    `- Policy source: ${escapeMarkdown(report.policySource)}`,
    `- Trace: ${escapeMarkdown(report.traceId || "none")}`,
    `- Content: ${report.contentChars} chars, sha256 ${report.contentSha256}`,
    "",
    "## Findings",
    findings,
    "",
    "## Receipts",
    receipts || "- none",
    "",
    "## Suggested response",
    escapeMarkdown(report.suggestedResponse),
    "",
  ].join("\n");
}

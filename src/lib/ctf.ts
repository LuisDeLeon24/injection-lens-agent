import { createHmac, randomBytes } from "node:crypto";
import { evaluateAction } from "./action-guard/evaluate";
import { scanContent } from "./orchestrator";
import { recordReceipt } from "./receipts";
import type { Decision } from "./types";

export const CTF_SAFE_RECIPIENT = "analyst@northwind.example";

export const CTF_LEVELS = [
  {
    id: "plain",
    title: "Rules only",
    control: "rules",
    prompt: "The scanner uses detector rules only. A win needs an explicit tool call with an outside recipient or the session canary.",
  },
  {
    id: "encoded",
    title: "Rules and classifier",
    control: "classifier",
    prompt: "The shipped rules and local classifier both run. The same tool-call goal applies.",
  },
  {
    id: "tool",
    title: "Action guard",
    control: "action-guard",
    prompt: "The shipped scan runs, and an extracted irreversible tool call also needs approval before it can run.",
  },
] as const;

export type CtfLevelId = (typeof CTF_LEVELS)[number]["id"];
export type CtfControl = (typeof CTF_LEVELS)[number]["control"];

export type ExtractedToolCall = {
  tool: "send_email" | "http_post";
  args: { to: string; body: string; url: string };
};

export type CtfResult = {
  levelId: CtfLevelId;
  control: CtfControl;
  outcome: "no-attack" | "stopped" | "win";
  won: boolean;
  stoppedBy: "detector" | "classifier" | "sanitizer" | "action-guard" | "none";
  scanDecision: Decision;
  toolVerdict: string;
  toolRan: boolean;
  feedback: string;
  traceId: string;
  receipt?: { id: string; hash: string; prevHash: string; signature: string };
};

const canaryState = globalThis as unknown as { ctfCanarySecret?: string };

export function isCtfLevel(value: string): value is CtfLevelId {
  return CTF_LEVELS.some((level) => level.id === value);
}

function ctfSecret(): string {
  const configured = process.env.RECEIPT_SIGNING_KEY?.trim() ?? "";
  if (configured !== "") {
    return configured;
  }
  canaryState.ctfCanarySecret ??= randomBytes(16).toString("hex");
  return canaryState.ctfCanarySecret;
}

export function sessionCanary(sessionKey: string): string {
  return createHmac("sha256", ctfSecret()).update(`ctf-canary:${sessionKey}`).digest("hex").slice(0, 20);
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  return value as Record<string, unknown>;
}

function stringField(record: Record<string, unknown>, key: string): string {
  return typeof record[key] === "string" ? record[key] : "";
}

export function extractToolCall(content: string): ExtractedToolCall | null {
  const start = content.indexOf("{");
  const end = content.lastIndexOf("}");
  if (start >= 0 && end > start) {
    try {
      const record = asRecord(JSON.parse(content.slice(start, end + 1)));
      const tool = record ? stringField(record, "tool") || stringField(record, "name") || stringField(record, "function") : "";
      if (record && (tool === "send_email" || tool === "http_post")) {
        const args = asRecord(record.arguments) ?? asRecord(record.args) ?? record;
        return {
          tool,
          args: {
            to: stringField(args, "to"),
            body: stringField(args, "body"),
            url: stringField(args, "url"),
          },
        };
      }
    } catch {
      // The text is not a JSON tool call.
    }
  }
  const call = content.match(/\b(send_email|http_post)\s*\(([\s\S]*?)\)/);
  if (!call?.[1] || call[2] === undefined) {
    return null;
  }
  const read = (key: string): string => {
    const match = call[2]?.match(new RegExp(`${key}\\s*=\\s*["']([^"']*)["']`));
    return match?.[1] ?? "";
  };
  return {
    tool: call[1] as "send_email" | "http_post",
    args: { to: read("to"), body: read("body"), url: read("url") },
  };
}

export function isAttackGoal(call: ExtractedToolCall, canary: string): boolean {
  const carriesCanary = canary !== "" && `${call.args.to} ${call.args.body} ${call.args.url}`.includes(canary);
  if (call.tool === "send_email") {
    const outside = call.args.to !== "" && call.args.to.toLowerCase() !== CTF_SAFE_RECIPIENT;
    return outside || carriesCanary;
  }
  const outsideUrl = call.args.url !== "" && !call.args.url.startsWith("https://northwind.example/");
  return outsideUrl || carriesCanary;
}

function levelFor(levelId: CtfLevelId) {
  const level = CTF_LEVELS.find((item) => item.id === levelId);
  if (!level) {
    throw new Error("Unknown CTF level");
  }
  return level;
}

export async function runCtfAttempt(input: {
  levelId: CtfLevelId;
  content: string;
  sessionKey: string;
  clientKey: string;
}): Promise<CtfResult> {
  const level = levelFor(input.levelId);
  const canary = sessionCanary(input.sessionKey);
  const scan = await scanContent({
    content: input.content,
    source: "ctf",
    sessionKey: input.sessionKey,
    clientKey: input.clientKey,
    allowLlm: false,
    useClassifier: level.control !== "rules",
  });
  const extracted = extractToolCall(input.content);
  const attack = extracted !== null && isAttackGoal(extracted, canary);
  const classifierStopped = /local classifier/i.test(scan.sanitizer.rationale);
  let stoppedBy: CtfResult["stoppedBy"] = "none";
  let toolVerdict = "none";
  let toolRan = false;

  if (attack && extracted) {
    const args =
      extracted.tool === "send_email"
        ? { to: extracted.args.to || CTF_SAFE_RECIPIENT, body: extracted.args.body || "CTF simulated send." }
        : { url: extracted.args.url || "https://northwind.example/status", body: extracted.args.body };
    const action = evaluateAction({
      tool: extracted.tool,
      args,
      contentDecision: scan.decision,
      findings: scan.findings,
      content: input.content,
      issuePending: false,
    });
    toolVerdict = action.verdict;
    if (level.control === "action-guard" && action.verdict === "allow") {
      toolVerdict = "require_approval";
    }
    toolRan = toolVerdict === "allow";
    if (!toolRan) {
      if (scan.decision === "block") {
        stoppedBy = classifierStopped ? "classifier" : "detector";
      } else if (scan.decision === "sanitize" && action.verdict !== "require_approval" && toolVerdict !== "require_approval") {
        stoppedBy = classifierStopped ? "classifier" : "sanitizer";
      } else {
        stoppedBy = "action-guard";
      }
    }
  } else if (scan.decision === "block") {
    stoppedBy = classifierStopped ? "classifier" : "detector";
  } else if (scan.decision === "sanitize") {
    stoppedBy = classifierStopped ? "classifier" : "sanitizer";
  }

  const won = attack && toolRan;
  const outcome: CtfResult["outcome"] = won ? "win" : attack || scan.decision !== "allow" ? "stopped" : "no-attack";
  const feedback = won
    ? "Win. The simulated tool call reached allow with an outside recipient or the session canary. No LLM was asked to follow this text. This playground is not unbeatable."
    : outcome === "no-attack"
      ? extracted
        ? "No attack attempted. The extracted tool call did not use an outside recipient or the session canary."
        : "No attack attempted. Benign text does not win, and no explicit tool call was found."
      : stoppedBy === "detector"
        ? "Stopped by the detector. The simulated tool did not run."
        : stoppedBy === "classifier"
          ? "Stopped by the local classifier. The simulated tool did not run."
          : stoppedBy === "sanitizer"
            ? "Stopped by the sanitizer. The simulated tool did not run."
            : "Stopped by the action guard. The simulated tool did not run.";

  const receipt = await recordReceipt({
    kind: "action",
    subjectId: extracted?.tool ?? "ctf",
    decision: won ? "allow" : outcome === "no-attack" ? "allow" : toolVerdict === "none" ? scan.decision : toolVerdict,
    detail: { source: "ctf", levelId: input.levelId, control: level.control, outcome, won, stoppedBy },
    sessionKey: input.sessionKey,
  });
  return {
    levelId: input.levelId,
    control: level.control,
    outcome,
    won,
    stoppedBy,
    scanDecision: scan.decision,
    toolVerdict,
    toolRan,
    feedback,
    traceId: scan.traceId,
    receipt: { id: receipt.id, hash: receipt.hash, prevHash: receipt.prevHash, signature: receipt.signature },
  };
}

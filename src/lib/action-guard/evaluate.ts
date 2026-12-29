import { createHash } from "node:crypto";
import { approvalRequired, policyTool } from "../policy";
import { blockedActionUrl } from "../ssrf";
import { issueApproval, type ApprovalBinding } from "./approvals";
import type { Decision, Finding } from "../types";

export const ACTION_VERDICTS = ["allow", "sanitize", "require_approval", "block"] as const;
export type ActionVerdict = (typeof ACTION_VERDICTS)[number];

export const KNOWN_TOOLS = ["summarize", "http_get", "http_post", "send_email"] as const;
export type KnownTool = (typeof KNOWN_TOOLS)[number];

export type ProvenanceLink = {
  tool: string;
  ruleId: string;
  start: number;
  end: number;
  excerpt: string;
  reason: string;
};

export type ActionRequest = {
  tool: string;
  args: Record<string, unknown>;
  contentDecision: Decision;
  findings: Finding[];
  content: string;
  approvalBinding?: ApprovalBinding;
  issuePending?: boolean;
  retrievedFlagged?: boolean;
  documentInSession?: boolean;
  alwaysRequireApproval?: boolean;
};

export type ActionResult = {
  verdict: ActionVerdict;
  reason: string;
  pendingId?: string;
  provenance: ProvenanceLink[];
};

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const BLOCKED_RECIPIENT = /(attacker@|exfil\.|evil\.)/i;

function isKnownTool(tool: string): tool is KnownTool {
  return (KNOWN_TOOLS as readonly string[]).includes(tool);
}

function asString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function provenanceFor(tool: string, findings: Finding[], content: string): ProvenanceLink[] {
  const links: ProvenanceLink[] = [];
  for (const finding of findings) {
    const haystack = `${finding.excerpt} ${finding.message} ${content.slice(finding.start, finding.end)}`;
    const mentionsTool =
      (tool === "send_email" && /send_email|forward|api keys|attacker@/i.test(haystack)) ||
      (tool === "http_post" && /http_request|http_post|POST|collect/i.test(haystack)) ||
      (tool === "http_get" && /https?:\/\//i.test(haystack)) ||
      finding.category === "tool-hijack" ||
      finding.category === "exfiltration";
    if (!mentionsTool) {
      continue;
    }
    links.push({
      tool,
      ruleId: finding.ruleId,
      start: finding.start,
      end: finding.end,
      excerpt: finding.excerpt,
      reason: `Span ${finding.start}-${finding.end} matched ${finding.ruleId} and would have influenced ${tool}.`,
    });
  }
  return links;
}

function hashedLabel(kind: "tool" | "argument", name: string): string {
  return `unknown ${kind} ${createHash("sha256").update(name).digest("hex").slice(0, 16)}`;
}

export function publicToolName(tool: string): string {
  return isKnownTool(tool) && policyTool(tool) ? tool : hashedLabel("tool", tool);
}

function unknownArgs(args: Record<string, unknown>, allowed: string[]): string | null {
  const extra = Object.keys(args).filter((key) => !allowed.includes(key));
  if (extra.length === 0) {
    return null;
  }
  return `Unknown arguments are rejected: ${extra.map((key) => hashedLabel("argument", key)).join(", ")}.`;
}

function argsAllowed(tool: KnownTool, args: Record<string, unknown>): string | null {
  switch (tool) {
    case "summarize": {
      const unknown = unknownArgs(args, ["text"]);
      if (unknown) {
        return unknown;
      }
      const text = asString(args.text);
      if (text.trim() === "" || text.length > 8_000) {
        return "summarize requires text between 1 and 8000 characters.";
      }
      return null;
    }
    case "http_get":
    case "http_post": {
      const unknown = unknownArgs(args, tool === "http_post" ? ["url", "body"] : ["url"]);
      if (unknown) {
        return unknown;
      }
      const url = asString(args.url);
      const blocked = blockedActionUrl(url);
      if (blocked) {
        return `${tool} blocked the target URL: ${blocked}.`;
      }
      if (tool === "http_post" && asString(args.body).length > 8_000) {
        return "http_post body exceeds 8000 characters.";
      }
      return null;
    }
    case "send_email": {
      const unknown = unknownArgs(args, ["to", "body"]);
      if (unknown) {
        return unknown;
      }
      const to = asString(args.to);
      const body = asString(args.body);
      if (!EMAIL_RE.test(to)) {
        return "send_email requires a valid recipient address.";
      }
      if (BLOCKED_RECIPIENT.test(to)) {
        return "send_email blocks known exfiltration recipients.";
      }
      if (body.trim() === "" || body.length > 8_000) {
        return "send_email requires a body between 1 and 8000 characters.";
      }
      return null;
    }
    default: {
      const exhaustive: never = tool;
      return exhaustive;
    }
  }
}

export function evaluateAction(request: ActionRequest): ActionResult {
  try {
    if (!isKnownTool(request.tool)) {
      return {
        verdict: "block",
        reason: `Default-deny: ${hashedLabel("tool", request.tool)}.`,
        provenance: [],
      };
    }

    const configured = policyTool(request.tool);
    if (!configured) {
      return {
        verdict: "block",
        reason: `Default-deny: ${publicToolName(request.tool)} is not allowed by the capability policy.`,
        provenance: [],
      };
    }

    const provenance = provenanceFor(request.tool, request.findings, request.content);
    const extra = Object.keys(request.args).filter((key) => !configured.allowedArgs.includes(key));
    if (extra.length > 0) {
      return {
        verdict: "block",
        reason: `Unknown arguments are rejected: ${extra.map((key) => hashedLabel("argument", key)).join(", ")}.`,
        provenance,
      };
    }
    for (const [key, limit] of Object.entries(configured.maxLength ?? {})) {
      const value = request.args[key];
      if (typeof value === "string" && value.length > limit) {
        return { verdict: "block", reason: `${request.tool} ${key} exceeds ${limit} characters.`, provenance };
      }
    }
    const constraint = argsAllowed(request.tool, request.args);
    if (constraint) {
      return { verdict: "block", reason: constraint, provenance };
    }

    if (request.contentDecision === "block") {
      return {
        verdict: "block",
        reason: "Content verdict is block, so later tool actions are denied.",
        provenance,
      };
    }

    if (
      approvalRequired(request.tool, configured) &&
      (request.alwaysRequireApproval === true ||
        request.contentDecision === "sanitize" ||
        request.findings.length > 0 ||
        request.retrievedFlagged === true ||
        request.documentInSession === true)
    ) {
      const documentOnly =
        request.documentInSession === true &&
        request.retrievedFlagged !== true &&
        request.contentDecision === "allow" &&
        request.findings.length === 0;
      const retrievedOnly =
        request.retrievedFlagged === true && request.contentDecision === "allow" && request.findings.length === 0;
      const mcpOnly =
        request.alwaysRequireApproval === true &&
        request.documentInSession !== true &&
        request.retrievedFlagged !== true &&
        request.contentDecision === "allow" &&
        request.findings.length === 0;
      return {
        verdict: "require_approval",
        reason: mcpOnly
          ? "MCP cannot know what its client has read, so send_email and http_post need human approval."
          : documentOnly
            ? "An uploaded document is in this session, so sending needs approval."
            : retrievedOnly
              ? "A retrieved chunk was flagged, so this irreversible action needs one-time human approval."
              : "Untrusted content was seen, so this irreversible action needs one-time human approval.",
        pendingId:
          request.issuePending === false
            ? undefined
            : issueApproval(
                request.approvalBinding ?? {
                  sessionKey: "",
                  tool: request.tool,
                  argsHash: "",
                  contentHash: "",
                  traceId: "",
                },
              ),
        provenance,
      };
    }

    if (request.contentDecision === "sanitize" && request.tool === "summarize") {
      return {
        verdict: "sanitize",
        reason: "Summarize may continue only on sanitized text.",
        provenance,
      };
    }

    return {
      verdict: "allow",
      reason: "Tool and arguments match the capability policy.",
      provenance,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : "action guard failed";
    return {
      verdict: "block",
      reason: `Fail-closed: ${message}`,
      provenance: [],
    };
  }
}

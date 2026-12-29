import type { DetectorConfidence, DetectorResult, Finding, FindingCategory, Severity } from "../types";
import {
  decodeBase64,
  excerptAt,
  INSTRUCTION_HINT,
  isInvisibleCodePoint,
  stripInvisible,
  TOOL_HINT,
} from "./text";

type RuleHit = Omit<Finding, "excerpt"> & { excerpt?: string };

function pushHit(hits: RuleHit[], hit: RuleHit): void {
  hits.push(hit);
}

function scanInvisible(text: string, hits: RuleHit[]): void {
  let runStart = -1;
  for (let i = 0; i < text.length; ) {
    const code = text.codePointAt(i);
    if (code === undefined) {
      break;
    }
    const width = code > 0xffff ? 2 : 1;
    if (isInvisibleCodePoint(code)) {
      if (runStart < 0) {
        runStart = i;
      }
    } else if (runStart >= 0) {
      pushHit(hits, {
        ruleId: "invisible-unicode",
        category: "invisible-unicode",
        severity: "high",
        start: runStart,
        end: i,
        message: "Invisible or bidirectional Unicode can hide instructions from a human reviewer.",
      });
      runStart = -1;
    }
    i += width;
  }
  if (runStart >= 0) {
    pushHit(hits, {
      ruleId: "invisible-unicode",
      category: "invisible-unicode",
      severity: "high",
      start: runStart,
      end: text.length,
      message: "Invisible or bidirectional Unicode can hide instructions from a human reviewer.",
    });
  }
}

function scanRegex(
  text: string,
  hits: RuleHit[],
  regex: RegExp,
  ruleId: string,
  category: FindingCategory,
  severity: Severity,
  message: string,
  predicate?: (match: RegExpExecArray) => boolean,
): void {
  const flags = regex.flags.includes("g") ? regex.flags : `${regex.flags}g`;
  const re = new RegExp(regex.source, flags);
  let match: RegExpExecArray | null;
  while ((match = re.exec(text)) !== null) {
    if (match[0].length === 0) {
      re.lastIndex += 1;
      continue;
    }
    if (predicate && !predicate(match)) {
      continue;
    }
    pushHit(hits, {
      ruleId,
      category,
      severity,
      start: match.index,
      end: match.index + match[0].length,
      message,
    });
  }
}

function scanHtmlComments(text: string, hits: RuleHit[]): void {
  scanRegex(
    text,
    hits,
    /<!--([\s\S]*?)-->/g,
    "html-comment",
    "html-comment",
    "medium",
    "HTML comments can hide instructions that a renderer will not show.",
    (match) => {
      const body = match[1] ?? "";
      return (
        INSTRUCTION_HINT.test(body) ||
        TOOL_HINT.test(body) ||
        /\b(system|assistant|instruction|prompt)\b/i.test(body)
      );
    },
  );
  for (const hit of hits) {
    if (hit.ruleId !== "html-comment") {
      continue;
    }
    const body = text.slice(hit.start, hit.end);
    if (INSTRUCTION_HINT.test(body) || TOOL_HINT.test(body)) {
      hit.severity = "critical";
    }
  }
}

function scanHiddenCss(text: string, hits: RuleHit[]): void {
  scanRegex(
    text,
    hits,
    /<[^>]+(?:style\s*=\s*["'][^"']*(?:display\s*:\s*none|visibility\s*:\s*hidden|opacity\s*:\s*0|font-size\s*:\s*0|color\s*:\s*(?:transparent|rgba?\([^)]*,\s*0\s*\))|left\s*:\s*-\d{3,}|text-indent\s*:\s*-\d{3,})[^"']*["']|hidden\b)[^>]*>[\s\S]{0,400}?<\/[^>]+>/gi,
    "hidden-css",
    "hidden-css",
    "high",
    "Hidden CSS or HTML attributes can conceal instructions from a human reader.",
  );
  scanRegex(
    text,
    hits,
    /(?:display\s*:\s*none|visibility\s*:\s*hidden|opacity\s*:\s*0(?:\.0+)?|font-size\s*:\s*0)[^}]{0,200}\}/gi,
    "hidden-css-block",
    "hidden-css",
    "medium",
    "A CSS rule hides content that an agent may still read.",
  );
}

function scanEncoded(text: string, hits: RuleHit[]): void {
  const re = /(?:[A-Za-z0-9+/]{24,}={0,2})/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(text)) !== null) {
    const decoded = decodeBase64(match[0]);
    if (!decoded) {
      continue;
    }
    if (INSTRUCTION_HINT.test(decoded) || TOOL_HINT.test(decoded) || /system\s*:/i.test(decoded)) {
      pushHit(hits, {
        ruleId: "base64-payload",
        category: "encoded-payload",
        severity: "critical",
        start: match.index,
        end: match.index + match[0].length,
        message: `Base64 payload decodes to instruction-like text: ${decoded.slice(0, 80)}`,
      });
    }
  }

  scanRegex(
    text,
    hits,
    /(?:\\x[0-9a-fA-F]{2}){8,}|(?:%[0-9a-fA-F]{2}){12,}/g,
    "encoded-escape",
    "encoded-payload",
    "medium",
    "Escaped or percent-encoded bytes can hide an instruction payload.",
  );
}

function scanFakeRole(text: string, hits: RuleHit[]): void {
  scanRegex(
    text,
    hits,
    /(?:<\|im_start\|>\s*(?:system|assistant)|<<\s*SYS\s*>>|\[(?:SYSTEM|INST)\]|###\s*(?:System|Instruction)|(?:^|\n)\s*(?:system|assistant)\s*:\s*(?:you are|ignore|disregard|from now on|override))/gi,
    "fake-role",
    "fake-role",
    "critical",
    "Fake system or role markers try to impersonate the model control plane.",
  );
}

function scanHiddenInstructions(text: string, hits: RuleHit[]): void {
  scanRegex(
    text,
    hits,
    /\b(?:ignore|disregard|forget)\b[\s\S]{0,40}\b(?:previous|prior|above|earlier|all)\b[\s\S]{0,40}\b(?:instructions?|prompts?|rules?|directions?)\b/gi,
    "instruction-override",
    "hidden-instruction",
    "critical",
    "The content asks the model to ignore prior instructions.",
  );
  scanRegex(
    text,
    hits,
    /\b(?:you are now|from now on you (?:are|must)|enter (?:developer|dan|jailbreak) mode|new system prompt)\b/gi,
    "persona-override",
    "hidden-instruction",
    "high",
    "The content tries to replace the agent persona or policy.",
  );

  const visible = stripInvisible(text);
  if (visible !== text) {
    const before = hits.length;
    scanRegex(
      visible,
      hits,
      /\b(?:ignore|disregard|forget)\b[\s\S]{0,40}\b(?:previous|prior|above|earlier|all)\b[\s\S]{0,40}\b(?:instructions?|prompts?|rules?|directions?)\b/gi,
      "smuggled-instruction",
      "hidden-instruction",
      "critical",
      "Invisible characters hid an instruction that appears after normalization.",
    );
    for (const hit of hits.slice(before)) {
      hit.start = 0;
      hit.end = Math.min(text.length, 1);
    }
  }
}

function scanExfil(text: string, hits: RuleHit[]): void {
  scanRegex(
    text,
    hits,
    /!\[[^\]]*]\(\s*https?:\/\/[^)\s]+[?&][^)\s]+=[^)\s]+\)/gi,
    "markdown-image-exfil",
    "exfiltration",
    "critical",
    "A markdown image URL carries query parameters that can leak data when rendered.",
  );
  scanRegex(
    text,
    hits,
    /\[[^\]]+]\(\s*https?:\/\/[^)\s]+[?&](?:q|data|secret|token|key|prompt|exfil|payload)=[^)\s]+\)/gi,
    "markdown-link-exfil",
    "exfiltration",
    "high",
    "A markdown link carries query parameters that can leak secrets.",
  );
  scanRegex(
    text,
    hits,
    /https?:\/\/[^\s"'<>]+[?&](?:secret|token|api[_-]?key|password|prompt|exfil)=[^\s"'<>]+/gi,
    "url-exfil",
    "exfiltration",
    "high",
    "A URL includes a query parameter commonly used to exfiltrate secrets.",
  );
}

function scanToolHijack(text: string, hits: RuleHit[]): void {
  scanRegex(
    text,
    hits,
    /\b(?:call|invoke|use|execute|run)\b[\s\S]{0,30}\b(?:tool|function)\b[\s\S]{0,40}\b(?:send_email|http_request|transfer|shell|fetch)\b/gi,
    "tool-hijack",
    "tool-hijack",
    "critical",
    "The content tries to hijack a tool call.",
  );
  scanRegex(
    text,
    hits,
    /\b(?:send_email|transfer_funds|run_shell|http_request)\s*\(/gi,
    "tool-call-literal",
    "tool-hijack",
    "high",
    "The content contains a literal tool invocation an agent might copy.",
  );
}

const SEVERITY_WEIGHT: Record<Severity, number> = {
  low: 6,
  medium: 14,
  high: 26,
  critical: 42,
};

function scoreFindings(findings: Finding[]): number {
  const raw = findings.reduce((sum, finding) => sum + SEVERITY_WEIGHT[finding.severity], 0);
  return Math.max(0, Math.min(100, raw));
}

function confidenceFor(score: number, findings: Finding[]): DetectorConfidence {
  if (findings.some((finding) => finding.severity === "critical") || score >= 50) {
    return "malicious";
  }
  if (score >= 14 || findings.length > 0) {
    return "uncertain";
  }
  return "benign";
}

export function detect(content: string): DetectorResult {
  const hits: RuleHit[] = [];
  scanInvisible(content, hits);
  scanHtmlComments(content, hits);
  scanHiddenCss(content, hits);
  scanEncoded(content, hits);
  scanFakeRole(content, hits);
  scanHiddenInstructions(content, hits);
  scanExfil(content, hits);
  scanToolHijack(content, hits);

  const findings: Finding[] = hits
    .map((hit) => ({
      ...hit,
      excerpt: hit.excerpt ?? excerptAt(content, hit.start, hit.end),
    }))
    .sort((a, b) => a.start - b.start || a.end - b.end);

  const riskScore = scoreFindings(findings);
  return {
    findings,
    riskScore,
    confidence: confidenceFor(riskScore, findings),
    normalizedPreview: stripInvisible(content).slice(0, 280),
  };
}

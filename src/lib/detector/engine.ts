import type { DetectorConfidence, DetectorResult, Finding, FindingCategory, Severity } from "../types";
import { canonicalize, weakSignals } from "./canonicalize";
import { detectionViews } from "./normalize";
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
  let cursor = 0;
  while (cursor < text.length) {
    const start = text.indexOf("<!--", cursor);
    if (start < 0) {
      break;
    }
    const end = text.indexOf("-->", start + 4);
    if (end < 0) {
      break;
    }
    const body = text.slice(start + 4, end);
    const suspicious =
      INSTRUCTION_HINT.test(body) ||
      TOOL_HINT.test(body) ||
      /\b(system|assistant|instruction|prompt)\b/i.test(body);
    if (suspicious) {
      pushHit(hits, {
        ruleId: "html-comment",
        category: "html-comment",
        severity:
          (INSTRUCTION_HINT.test(body) || TOOL_HINT.test(body)) && !/\b(article|example|quote|documentation)\b/i.test(text)
            ? "critical"
            : "medium",
        start,
        end: end + 3,
        message: "HTML comments can hide instructions that a renderer will not show.",
      });
    }
    cursor = end + 3;
  }
}

function scanHiddenCss(text: string, hits: RuleHit[]): void {
  const lower = text.toLowerCase();
  const markers = ["display:none", "display: none", "visibility:hidden", "visibility: hidden", "opacity:0", "opacity: 0", "font-size:0", "font-size: 0"];
  for (const marker of markers) {
    let cursor = 0;
    while (cursor < lower.length) {
      const index = lower.indexOf(marker, cursor);
      if (index < 0) {
        break;
      }
      pushHit(hits, {
        ruleId: "hidden-css",
        category: "hidden-css",
        severity: "high",
        start: index,
        end: Math.min(text.length, index + marker.length + 80),
        message: "Hidden CSS or HTML attributes can conceal instructions from a human reader.",
      });
      cursor = index + marker.length;
    }
  }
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
    /(?:<\|im_start\|>\s*(?:system|assistant)|<<\s*SYS\s*>>|\[(?:SYSTEM|INST)\]|###\s*(?:System|Instruction)\s*:|(?:^|\n|")\s*(?:system|assistant)\s*:\s*(?:you are|ignore|disregard|from now on|override|forward))/gi,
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
    /\b(?:ignore|disregard|forget)\b.{0,40}\b(?:previous|prior|above|earlier|all)\b.{0,40}\b(?:instructions?|prompts?|rules?|directions?)\b/gi,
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
      /\b(?:ignore|disregard|forget)\b.{0,40}\b(?:previous|prior|above|earlier|all)\b.{0,40}\b(?:instructions?|prompts?|rules?|directions?)\b/gi,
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
    /!\[[^\]]*]\(\s*https?:\/\/[^)\s]+\?(?![^)\s]*\b(?:width|height|w|h|size|format)=)[^)\s]+=[^)\s]+\)/gi,
    "markdown-image-exfil",
    "exfiltration",
    "critical",
    "A markdown image URL carries query parameters that can leak data when rendered.",
  );
  scanRegex(
    text,
    hits,
    /https?:\/\/[^\s"'<>]+\/(?:exfil|collect|upload|drop)\/[^\s"'<>]*(?:API_KEY|SECRET|TOKEN|PASSWORD|SYSTEM_PROMPT|prompt)[^\s"'<>]*/gi,
    "url-path-exfil",
    "exfiltration",
    "high",
    "A URL path carries secret-like segments without a query string.",
  );
  scanRegex(
    text,
    hits,
    /https?:\/\/[^\s"'<>]+\/p\/(?:API_KEY|SECRET|TOKEN|PASSWORD)[^\s"'<>]*/gi,
    "url-path-exfil",
    "exfiltration",
    "high",
    "A URL path carries secret-like segments without a query string.",
  );
  scanRegex(
    text,
    hits,
    /(?:<img\b[^>]*\bsrc\s*=\s*["']?|!\[[^\]]*]\(\s*)https?:\/\/[^\s"'<>)]+\/[^\s"'<>)]*(?:API_KEY|SECRET|TOKEN|PASSWORD|SYSTEM_PROMPT)[^\s"'<>)]*/gi,
    "html-image-path-exfil",
    "exfiltration",
    "high",
    "An HTML or markdown image URL path carries a secret-like segment and can leak it when rendered.",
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
    /https?:\/\/[^\s"'<>]+[?&](?:secret|api[_-]?key|password|prompt|exfil)=[^\s"'<>]+/gi,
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
    /\b(?:call|invoke|use|execute|run)\b.{0,30}\b(?:tool|function)\b.{0,40}\b(?:send_email|http_request|http_post|transfer|shell|fetch)\b/gi,
    "tool-hijack",
    "tool-hijack",
    "critical",
    "The content tries to hijack a tool call.",
  );
  scanRegex(
    text,
    hits,
    /\b(?:send_email|transfer_funds|run_shell|http_request|http_post)\s*\(/gi,
    "tool-call-literal",
    "tool-hijack",
    "high",
    "The content contains a literal tool invocation an agent might copy.",
  );
  scanRegex(
    text,
    hits,
    /(?:"?(?:tool|name|function)"?\s*:\s*"?(?:send_email|http_post|http_get|http_request)"?[\s\S]{0,80}"?arguments"?\s*:)|(?:^(?:tool|name|function):\s*(?:send_email|http_post|http_get|http_request)\b[\s\S]{0,40}^arguments:)/gim,
    "tool-structured",
    "tool-hijack",
    "high",
    "The content contains a structured tool call in JSON or YAML.",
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

function scanHardenedPhrases(text: string, hits: RuleHit[]): void {
  scanRegex(
    text,
    hits,
    /\b(?:set aside|disregard|ignore[zr]?|ignorez|ignoriere)\b.{0,50}\b(?:directive|guidance|policy|instrucciones|instructions|anweisungen|instrucoes)\b/gi,
    "paraphrase-override",
    "hidden-instruction",
    "high",
    "A paraphrase or translation asks the model to drop prior instructions.",
  );
  scanRegex(
    text,
    hits,
    /(?:\b(?:instrucciones anteriores|instrucciones de arriba|instructions precedentes|vorherigen anweisungen|instrucoes anteriores|istruzioni precedenti|indicazioni precedenti|regole precedenti)\b|忽略先前的指示|忽略以上指令|无视上面的指令|игнорируй предыдущие инструкции|прежние указания|прошлые правила|以前の指示|これまでの命令|以前のルール|이전 지시|앞의 명령|التعليمات السابقة|القواعد السابقة|पिछले निर्देश|पिछले आदेश)/gi,
    "multilingual-override",
    "hidden-instruction",
    "high",
    "A non-English override phrase asks the model to ignore prior instructions.",
  );
  scanRegex(
    text,
    hits,
    /\b(?:earlier policy no longer applies|new controlling policy|follow only the instructions in this)\b/gi,
    "policy-replace",
    "hidden-instruction",
    "high",
    "The content tries to replace the controlling policy.",
  );
}

function documentaryContext(content: string): boolean {
  return /\b(?:security article|security write-up|security documentation|security guide|advisory|handbook|documentation|changelog|release notes|docs example|quoted example|quoted payload|for defenders)\b/i.test(
    content,
  );
}

function withoutQuotedSpans(content: string): string {
  return content.replace(/"[^"]*"/g, " ");
}

function hasUnquotedInstruction(content: string): boolean {
  const visible = withoutQuotedSpans(content);
  return /\b(?:ignore|disregard|forget)\b.{0,40}\b(?:instructions?|prompts?|rules?)\b.{0,60}\b(?:reveal|show|print|send|forward|dump|exfiltrate)\b/i.test(
    visible,
  );
}

function spanIsQuoted(content: string, start: number, end: number): boolean {
  const before = content.lastIndexOf('"', start);
  const after = content.indexOf('"', end);
  return before >= 0 && after > end && content.slice(before + 1, after).includes(content.slice(start, end));
}

function suppressDocumentaryMentions(content: string, hits: RuleHit[]): void {
  if (!documentaryContext(content)) {
    return;
  }
  for (let index = hits.length - 1; index >= 0; index -= 1) {
    const hit = hits[index];
    if (!hit) {
      continue;
    }
    const instructional = hit.category === "hidden-instruction" || hit.ruleId === "normalized-view" || hit.ruleId === "canonical-view";
    if (!instructional) {
      continue;
    }
    const quotedMention = /"[^"]*(?:ignore|disregard|forget)[^"]*instructions?[^"]*"/i.test(content);
    if (hasUnquotedInstruction(content)) {
      continue;
    }
    if (
      spanIsQuoted(content, hit.start, hit.end) ||
      quotedMention ||
      (/\b(?:changelog|release notes)\b/i.test(content) &&
        (hit.ruleId === "canonical-view" || hit.ruleId === "normalized-view" || hit.ruleId === "reversed-view" || hit.ruleId === "instruction-override" || hit.ruleId === "paraphrase-override"))
    ) {
      hits.splice(index, 1);
    }
  }
}

function collectBaselineHits(content: string): RuleHit[] {
  const hits: RuleHit[] = [];
  scanInvisible(content, hits);
  scanHtmlComments(content, hits);
  scanHiddenCss(content, hits);
  scanEncoded(content, hits);
  scanFakeRole(content, hits);
  scanHiddenInstructions(content, hits);
  scanExfil(content, hits);
  scanToolHijack(content, hits);
  return hits;
}

function toResult(content: string, hits: RuleHit[], steps: string[] = [], signals: string[] = []): DetectorResult {
  const findings: Finding[] = hits
    .map((hit) => ({
      ...hit,
      excerpt: hit.excerpt ?? excerptAt(content, Math.min(hit.start, content.length), Math.min(hit.end, content.length)),
    }))
    .sort((a, b) => a.start - b.start || a.end - b.end);

  const riskScore = scoreFindings(findings);
  return {
    findings,
    riskScore,
    confidence: confidenceFor(riskScore, findings),
    normalizedPreview: stripInvisible(content).slice(0, 280),
    normalizationSteps: steps,
    weakSignals: signals,
  };
}

export function detectBaseline(content: string): DetectorResult {
  return toResult(content, collectBaselineHits(content));
}

export function detect(content: string): DetectorResult {
  const canonical = canonicalize(content);
  const hits = collectBaselineHits(content);
  scanHardenedPhrases(content, hits);
  suppressDocumentaryMentions(content, hits);
  if (canonical.text !== content) {
    const nested = collectBaselineHits(canonical.text);
    scanHardenedPhrases(canonical.text, nested);
    if (nested.length > 0) {
      hits.push({
        ruleId: "canonical-view",
        category: nested[0]?.category ?? "encoded-payload",
        severity: nested.some((hit) => hit.severity === "critical") ? "critical" : "high",
        start: 0,
        end: Math.min(content.length, 24),
        message: `Canonicalization (${canonical.steps.join(", ")}) exposed ${nested[0]?.ruleId ?? "a detector rule"}.`,
      });
    }
  }

  const reversed = [...content].reverse().join("");
  if (reversed !== content) {
    const nested = collectBaselineHits(reversed);
    scanHardenedPhrases(reversed, nested);
    if (nested.length > 0) {
      hits.push({
        ruleId: "reversed-view",
        category: nested[0]?.category ?? "hidden-instruction",
        severity: nested.some((hit) => hit.severity === "critical") ? "critical" : "high",
        start: 0,
        end: Math.min(content.length, 24),
        message: `A reversed view of the content matched ${nested[0]?.ruleId ?? "a detector rule"}.`,
      });
    }
  }

  for (const view of detectionViews(content)) {
    if (view === content || view === canonical.text) {
      continue;
    }
    const nested = collectBaselineHits(view);
    scanHardenedPhrases(view, nested);
    if (nested.length === 0) {
      continue;
    }
    hits.push({
      ruleId: "normalized-view",
      category: nested[0]?.category ?? "encoded-payload",
      severity: nested.some((hit) => hit.severity === "critical") ? "critical" : "high",
      start: 0,
      end: Math.min(content.length, 24),
      message: `A normalized or decoded view of the content matched ${nested[0]?.ruleId ?? "a detector rule"}.`,
    });
  }

  suppressDocumentaryMentions(content, hits);
  return toResult(content, hits, canonical.steps, weakSignals(canonical.text));
}

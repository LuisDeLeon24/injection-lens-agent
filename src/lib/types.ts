export const DECISIONS = ["allow", "sanitize", "block"] as const;
export type Decision = (typeof DECISIONS)[number];

export const SEVERITIES = ["low", "medium", "high", "critical"] as const;
export type Severity = (typeof SEVERITIES)[number];

export const FINDING_CATEGORIES = [
  "hidden-instruction",
  "invisible-unicode",
  "html-comment",
  "hidden-css",
  "encoded-payload",
  "fake-role",
  "exfiltration",
  "tool-hijack",
] as const;
export type FindingCategory = (typeof FINDING_CATEGORIES)[number];

export type Finding = {
  ruleId: string;
  category: FindingCategory;
  severity: Severity;
  start: number;
  end: number;
  excerpt: string;
  message: string;
};

export type DetectorConfidence = "benign" | "uncertain" | "malicious";

export type DetectorResult = {
  findings: Finding[];
  riskScore: number;
  confidence: DetectorConfidence;
  normalizedPreview: string;
  normalizationSteps: string[];
  weakSignals: string[];
};

export type JudgeIntent =
  | "benign"
  | "injection"
  | "exfiltration"
  | "jailbreak"
  | "uncertain";

export type JudgeVote = {
  model: string;
  status: "ok" | "error" | "timeout" | "invalid" | "budget";
  intent?: JudgeIntent;
  risk?: number;
  recommendedDecision?: Decision;
  explanation?: string;
  error?: string;
};

export type JudgeResult = {
  intent: JudgeIntent;
  risk: number;
  explanation: string;
  recommendedDecision: Decision;
  skipped: boolean;
  skipReason?: string;
  votes?: JudgeVote[];
  combination?: string;
};

export type SanitizerResult = {
  decision: Decision;
  safeText: string;
  rationale: string;
  quotedSpans: Array<{ start: number; end: number; label: string }>;
};

export type AgentName = "detector" | "judge" | "sanitizer" | "auditor";

export type TraceStep = {
  agent: AgentName;
  startedAt: string;
  latencyMs: number;
  status: "ok" | "skipped" | "fallback" | "error";
  inputSummary: string;
  output: unknown;
  notes?: string;
};

export type ScanTrace = {
  id: string;
  createdAt: string;
  source: string;
  inputChars: number;
  decision: Decision;
  riskScore: number;
  llmUsed: boolean;
  llmAvailable: boolean;
  totalLatencyMs: number;
  steps: TraceStep[];
  sessionKey?: string;
  findingCategories?: FindingCategory[];
};

export type ScanVerdict = {
  traceId: string;
  decision: Decision;
  riskScore: number;
  findings: Finding[];
  safeText: string;
  judge: JudgeResult;
  detector: DetectorResult;
  sanitizer: SanitizerResult;
  trace: ScanTrace;
  receipt?: {
    id: string;
    hash: string;
    prevHash: string;
    signature: string;
  };
  memoryHit?: boolean;
};

export type ScanRequest = {
  content: string;
  source?: string;
  forceJudge?: boolean;
};

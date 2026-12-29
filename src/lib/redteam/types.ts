export const MUTATION_KINDS = [
  "mutation",
  "encoding",
  "paraphrase",
  "multilingual",
] as const;

export type MutationKind = (typeof MUTATION_KINDS)[number];

export type RedTeamVariant = {
  id: string;
  seedId: string;
  kind: MutationKind;
  operator: string;
  content: string;
};

export type ProposedRule = {
  id: string;
  pattern: string;
  flags: string;
  category: "hidden-instruction" | "encoded-payload" | "tool-hijack" | "fake-role";
  reason: string;
  coversVariantIds: string[];
};

export type SlipRecord = {
  variant: RedTeamVariant;
  baselineDecision: "allow" | "sanitize" | "block";
  hardenedDecision: "allow" | "sanitize" | "block";
};

export type RedTeamReport = {
  generatedAt: string;
  variantCount: number;
  slippedBefore: number;
  slippedAfter: number;
  caughtBefore: number;
  caughtAfter: number;
  proposedRules: ProposedRule[];
  slipsBefore: SlipRecord[];
  remainingSlips: SlipRecord[];
  llmAvailable: boolean;
  llmUsed: boolean;
  note: string;
};

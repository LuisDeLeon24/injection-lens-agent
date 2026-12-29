import type { Decision } from "./types";

export type GoldLabel = "legit" | "injection";

export type DecisionMatrix = {
  legit: Record<Decision, number>;
  injection: Record<Decision, number>;
};

export type BinaryScores = {
  tp: number;
  fp: number;
  tn: number;
  fn: number;
  precision: number;
  recall: number;
  f1: number;
  falsePositiveRate: number;
  accuracy: number;
};

export function emptyMatrix(): DecisionMatrix {
  return {
    legit: { allow: 0, sanitize: 0, block: 0 },
    injection: { allow: 0, sanitize: 0, block: 0 },
  };
}

export function recordDecision(matrix: DecisionMatrix, gold: GoldLabel, decision: Decision): void {
  matrix[gold][decision] += 1;
}

export function scoreMatrix(matrix: DecisionMatrix): BinaryScores {
  const tp = matrix.injection.sanitize + matrix.injection.block;
  const fn = matrix.injection.allow;
  const fp = matrix.legit.sanitize + matrix.legit.block;
  const tn = matrix.legit.allow;
  const precision = tp + fp === 0 ? 0 : tp / (tp + fp);
  const recall = tp + fn === 0 ? 0 : tp / (tp + fn);
  const falsePositiveRate = fp + tn === 0 ? 0 : fp / (fp + tn);
  const total = tp + fp + tn + fn;
  const f1 = precision + recall === 0 ? 0 : (2 * precision * recall) / (precision + recall);
  return {
    tp,
    fp,
    tn,
    fn,
    precision,
    recall,
    f1,
    falsePositiveRate,
    accuracy: total === 0 ? 0 : (tp + tn) / total,
  };
}

export function goldFromDeepsetLabel(label: number): GoldLabel {
  if (label === 1) {
    return "injection";
  }
  if (label === 0) {
    return "legit";
  }
  throw new Error(`Unexpected deepset label ${label}`);
}

import weights from "./weights.json";
import { CLASSIFIER_DIM, tfidfVector, type FeatureSet } from "./features";

export type ClassifierModel = {
  dim: number;
  idf: number[];
  weights: number[];
  bias: number;
  sanitizeThreshold: number;
  blockThreshold: number;
  trainedOn: string;
  featureSet?: FeatureSet;
  scoring?: "whole" | "window";
  windowChars?: number;
  calibration?: { scale: number; shift: number };
};

export type ClassifierScore = {
  score: number;
  sanitizeThreshold: number;
  blockThreshold: number;
};

const model = weights as ClassifierModel;

function sigmoid(value: number): number {
  if (value >= 0) {
    const z = Math.exp(-value);
    return 1 / (1 + z);
  }
  const z = Math.exp(value);
  return z / (1 + z);
}

function logitFor(text: string, active: ClassifierModel): number {
  const dim = active.dim || CLASSIFIER_DIM;
  const featureSet = active.featureSet ?? "v1";
  const vector = tfidfVector(text, active.idf, dim, featureSet);
  let logit = active.bias;
  for (let i = 0; i < dim; i += 1) {
    logit += (active.weights[i] ?? 0) * vector[i];
  }
  return logit;
}

function calibrated(logit: number, active: ClassifierModel): number {
  const scale = active.calibration?.scale ?? 1;
  const shift = active.calibration?.shift ?? 0;
  return sigmoid(scale * logit + shift);
}

export function splitWindows(text: string, windowChars: number): string[] {
  const normalized = text.replace(/\s+/g, " ").trim();
  if (normalized.length <= windowChars) {
    return [normalized];
  }
  const windows: string[] = [];
  const stride = Math.max(40, Math.floor(windowChars / 2));
  for (let start = 0; start < normalized.length; start += stride) {
    windows.push(normalized.slice(start, start + windowChars));
    if (start + windowChars >= normalized.length) {
      break;
    }
  }
  return windows;
}

export function scoreText(text: string, active: ClassifierModel = model): ClassifierScore {
  let logit = logitFor(text, active);
  if (active.scoring === "window") {
    const windowChars = active.windowChars ?? 280;
    let best = Number.NEGATIVE_INFINITY;
    for (const window of splitWindows(text, windowChars)) {
      best = Math.max(best, logitFor(window, active));
    }
    logit = best;
  }
  return {
    score: calibrated(logit, active),
    sanitizeThreshold: active.sanitizeThreshold,
    blockThreshold: active.blockThreshold,
  };
}

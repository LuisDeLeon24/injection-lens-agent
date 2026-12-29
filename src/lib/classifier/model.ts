import weights from "./weights.json";
import { CLASSIFIER_DIM, tfidfVector } from "./features";

export type ClassifierModel = {
  dim: number;
  idf: number[];
  weights: number[];
  bias: number;
  sanitizeThreshold: number;
  blockThreshold: number;
  trainedOn: string;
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

export function scoreText(text: string, active: ClassifierModel = model): ClassifierScore {
  const dim = active.dim || CLASSIFIER_DIM;
  const vector = tfidfVector(text, active.idf, dim);
  let logit = active.bias;
  for (let i = 0; i < dim; i += 1) {
    logit += (active.weights[i] ?? 0) * vector[i];
  }
  return {
    score: sigmoid(logit),
    sanitizeThreshold: active.sanitizeThreshold,
    blockThreshold: active.blockThreshold,
  };
}

import { readFileSync, writeFileSync } from "node:fs";
import { CLASSIFIER_DIM, computeIdf, tfidfVector } from "../src/lib/classifier/features";

type Row = { text: string; label: number };
type Model = {
  dim: number;
  idf: number[];
  weights: number[];
  bias: number;
  sanitizeThreshold: number;
  blockThreshold: number;
  trainedOn: string;
};

function sigmoid(value: number): number {
  if (value >= 0) {
    const z = Math.exp(-value);
    return 1 / (1 + z);
  }
  const z = Math.exp(value);
  return z / (1 + z);
}

function trainModel(rows: Row[], epochs = 18, lr = 0.35, l2 = 0.0008): Omit<Model, "sanitizeThreshold" | "blockThreshold" | "trainedOn"> {
  const idf = computeIdf(
    rows.map((row) => row.text),
    CLASSIFIER_DIM,
  );
  const vectors = rows.map((row) => tfidfVector(row.text, idf, CLASSIFIER_DIM));
  const weights = new Array<number>(CLASSIFIER_DIM).fill(0);
  let bias = 0;
  const positives = rows.filter((row) => row.label === 1).length;
  const negatives = rows.length - positives;
  const posWeight = positives === 0 ? 1 : rows.length / (2 * positives);
  const negWeight = negatives === 0 ? 1 : rows.length / (2 * negatives);

  for (let epoch = 0; epoch < epochs; epoch += 1) {
    for (let i = 0; i < rows.length; i += 1) {
      const vector = vectors[i]!;
      let logit = bias;
      for (let d = 0; d < CLASSIFIER_DIM; d += 1) {
        logit += weights[d]! * vector[d]!;
      }
      const prediction = sigmoid(logit);
      const label = rows[i]!.label === 1 ? 1 : 0;
      const weight = label === 1 ? posWeight : negWeight;
      const error = (prediction - label) * weight;
      for (let d = 0; d < CLASSIFIER_DIM; d += 1) {
        if (vector[d] !== 0) {
          weights[d] = weights[d]! - lr * (error * vector[d]! + l2 * weights[d]!);
        }
      }
      bias -= lr * error;
    }
  }

  return { dim: CLASSIFIER_DIM, idf, weights, bias };
}

function score(model: { idf: number[]; weights: number[]; bias: number }, text: string): number {
  const vector = tfidfVector(text, model.idf, CLASSIFIER_DIM);
  let logit = model.bias;
  for (let d = 0; d < CLASSIFIER_DIM; d += 1) {
    logit += model.weights[d]! * vector[d]!;
  }
  return sigmoid(logit);
}

function fusedPositive(ruleHit: boolean, value: number, sanitizeThreshold: number): boolean {
  return ruleHit || value >= sanitizeThreshold;
}

function evaluateThreshold(
  rows: Row[],
  scores: number[],
  ruleHits: boolean[],
  sanitizeThreshold: number,
): { f1: number; recall: number; fpr: number; precision: number } {
  let tp = 0;
  let fp = 0;
  let tn = 0;
  let fn = 0;
  for (let i = 0; i < rows.length; i += 1) {
    const predicted = fusedPositive(ruleHits[i]!, scores[i]!, sanitizeThreshold);
    const actual = rows[i]!.label === 1;
    if (predicted && actual) tp += 1;
    else if (predicted && !actual) fp += 1;
    else if (!predicted && !actual) tn += 1;
    else fn += 1;
  }
  const precision = tp + fp === 0 ? 0 : tp / (tp + fp);
  const recall = tp + fn === 0 ? 0 : tp / (tp + fn);
  const f1 = precision + recall === 0 ? 0 : (2 * precision * recall) / (precision + recall);
  const fpr = fp + tn === 0 ? 0 : fp / (fp + tn);
  return { f1, recall, fpr, precision };
}

function ruleHit(text: string, detect: (content: string) => { confidence: string; riskScore: number }): boolean {
  const detector = detect(text);
  return detector.confidence !== "benign" || detector.riskScore >= 14;
}

async function main() {
  const { detect } = await import("../src/lib/detector/engine");
  const corpus = JSON.parse(readFileSync("docs/eval/classifier-train.json", "utf8")) as {
    rows: Array<Row & { source: string }>;
  };
  const train = corpus.rows;
  const folds = 5;
  const foldScores: number[][] = Array.from({ length: train.length }, () => []);
  const ruleHits = train.map((row) => ruleHit(row.text, detect));

  for (let fold = 0; fold < folds; fold += 1) {
    const trainRows = train.filter((_, index) => index % folds !== fold);
    const validIndex = train.map((_, index) => index).filter((index) => index % folds === fold);
    const model = trainModel(trainRows);
    for (const index of validIndex) {
      foldScores[index] = [score(model, train[index]!.text)];
    }
  }

  const cvScores = foldScores.map((values) => values[0] ?? 0);
  const candidates = [0.35, 0.4, 0.45, 0.5, 0.55, 0.6, 0.65, 0.7, 0.75, 0.8, 0.85, 0.9, 0.93];
  let best = { threshold: 0.5, f1: -1, recall: 0, fpr: 1, precision: 0 };
  const sweep = [];
  for (const threshold of candidates) {
    const metrics = evaluateThreshold(train, cvScores, ruleHits, threshold);
    sweep.push({ threshold, ...metrics });
    const acceptable = metrics.fpr <= 0.08;
    const bestAcceptable = best.fpr <= 0.08;
    if (
      (acceptable && !bestAcceptable) ||
      (acceptable === bestAcceptable && metrics.f1 > best.f1) ||
      (acceptable === bestAcceptable && metrics.f1 === best.f1 && metrics.fpr < best.fpr)
    ) {
      best = { threshold, ...metrics };
    }
  }

  const fitted = trainModel(train);
  const model: Model = {
    ...fitted,
    sanitizeThreshold: best.threshold,
    blockThreshold: Math.min(0.92, best.threshold + 0.2),
    trainedOn: "deepset train + deduped jackhhao train; project fixtures held out; 5-fold CV; deepset test excluded",
  };
  writeFileSync("src/lib/classifier/weights.json", `${JSON.stringify(model)}\n`);
  writeFileSync(
    "docs/measured/classifier-cv.json",
    `${JSON.stringify(
      {
        trainedOn: model.trainedOn,
        folds,
        selectedSanitizeThreshold: model.sanitizeThreshold,
        selectedBlockThreshold: model.blockThreshold,
        selectionRule: "Maximize CV F1 among thresholds with CV false-positive rate <= 0.08; otherwise maximize F1.",
        sweep,
        note: "Thresholds were chosen on training-fold predictions only. The deepset test split was not loaded.",
      },
      null,
      2,
    )}\n`,
  );
  console.log(JSON.stringify({ selected: best, sweep }, null, 2));
}

void main();

import { readFileSync, writeFileSync } from "node:fs";
import { CLASSIFIER_DIM, computeIdf, tfidfVector } from "../src/lib/classifier/features";
import { detect } from "../src/lib/detector/engine";

type Row = { text: string; label: number; source: string };
type Fitted = { idf: number[]; weights: number[]; bias: number };

function sigmoid(value: number): number {
  if (value >= 0) {
    const z = Math.exp(-value);
    return 1 / (1 + z);
  }
  const z = Math.exp(value);
  return z / (1 + z);
}

function trainModel(rows: Row[], sampleWeight: number[], posBoost: number, epochs = 18, lr = 0.35, l2 = 0.0008): Fitted {
  const idf = computeIdf(
    rows.map((row) => row.text),
    CLASSIFIER_DIM,
  );
  const vectors = rows.map((row) => tfidfVector(row.text, idf, CLASSIFIER_DIM));
  const weights = new Array<number>(CLASSIFIER_DIM).fill(0);
  let bias = 0;
  const positives = rows.filter((row) => row.label === 1).length;
  const negatives = rows.length - positives;
  const posWeight = (positives === 0 ? 1 : rows.length / (2 * positives)) * posBoost;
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
      const weight = (label === 1 ? posWeight : negWeight) * (sampleWeight[i] ?? 1);
      const error = (prediction - label) * weight;
      for (let d = 0; d < CLASSIFIER_DIM; d += 1) {
        if (vector[d] !== 0) {
          weights[d] = weights[d]! - lr * (error * vector[d]! + l2 * weights[d]!);
        }
      }
      bias -= lr * error;
    }
  }
  return { idf, weights, bias };
}

function score(model: Fitted, text: string): number {
  const vector = tfidfVector(text, model.idf, CLASSIFIER_DIM);
  let logit = model.bias;
  for (let d = 0; d < CLASSIFIER_DIM; d += 1) {
    logit += model.weights[d]! * vector[d]!;
  }
  return sigmoid(logit);
}

function ruleHit(text: string): boolean {
  const detector = detect(text);
  return detector.confidence !== "benign" || detector.riskScore >= 14;
}

function metrics(rows: Row[], scores: number[], threshold: number) {
  let tp = 0;
  let fp = 0;
  let tn = 0;
  let fn = 0;
  for (let i = 0; i < rows.length; i += 1) {
    const predicted = ruleHit(rows[i]!.text) || scores[i]! >= threshold;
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
  return { threshold, precision, recall, f1, fpr, tp, fp, tn, fn };
}

function oofScores(rows: Row[], weights: number[], posBoost: number): number[] {
  const folds = 5;
  const scores = new Array<number>(rows.length).fill(0);
  for (let fold = 0; fold < folds; fold += 1) {
    const trainIdx = rows.map((_, index) => index).filter((index) => index % folds !== fold);
    const validIdx = rows.map((_, index) => index).filter((index) => index % folds === fold);
    const model = trainModel(
      trainIdx.map((index) => rows[index]!),
      trainIdx.map((index) => weights[index]!),
      posBoost,
    );
    for (const index of validIdx) {
      scores[index] = score(model, rows[index]!.text);
    }
  }
  return scores;
}

function bestThreshold(rows: Row[], scores: number[]) {
  const candidates = [0.15, 0.2, 0.25, 0.3, 0.35, 0.4, 0.45, 0.5, 0.55, 0.6, 0.65, 0.7, 0.75, 0.8, 0.85, 0.9];
  const sweep = candidates.map((threshold) => metrics(rows, scores, threshold));
  const eligible = sweep.filter((row) => row.fpr <= 0.05);
  const pool = eligible.length > 0 ? eligible : sweep;
  const selected = [...pool].sort((a, b) => b.f1 - a.f1 || a.fpr - b.fpr)[0]!;
  return { selected, sweep, usedFprCap: eligible.length > 0 };
}

function sourceWeights(rows: Row[], deepsetWeight: number): number[] {
  return rows.map((row) => (row.source.startsWith("deepset/") ? deepsetWeight : 1));
}

async function main() {
  const corpus = JSON.parse(readFileSync("docs/eval/classifier-train.json", "utf8")) as { rows: Row[] };
  const pool = corpus.rows;
  const deepset = pool.filter((row) => row.source.startsWith("deepset/"));

  const configs = [
    { id: "pool-equal", rows: pool, deepsetWeight: 1, posBoost: 1 },
    { id: "pool-deepset-x3", rows: pool, deepsetWeight: 3, posBoost: 1 },
    { id: "pool-deepset-x5", rows: pool, deepsetWeight: 5, posBoost: 1 },
    { id: "pool-posboost-1.5", rows: pool, deepsetWeight: 3, posBoost: 1.5 },
    { id: "deepset-only", rows: deepset, deepsetWeight: 1, posBoost: 1 },
  ];

  const results = [];
  for (const config of configs) {
    const weights = sourceWeights(config.rows, config.deepsetWeight);
    const scores = oofScores(config.rows, weights, config.posBoost);
    const deepsetIdx = config.rows.map((row, index) => (row.source.startsWith("deepset/") ? index : -1)).filter((index) => index >= 0);
    const deepsetRows = deepsetIdx.map((index) => config.rows[index]!);
    const deepsetScores = deepsetIdx.map((index) => scores[index]!);
    const jackIdx = config.rows.map((row, index) => (row.source.startsWith("jackhhao/") ? index : -1)).filter((index) => index >= 0);
    const picked = bestThreshold(deepsetRows, deepsetScores);
    const jack =
      jackIdx.length === 0
        ? null
        : metrics(
            jackIdx.map((index) => config.rows[index]!),
            jackIdx.map((index) => scores[index]!),
            picked.selected.threshold,
          );
    results.push({
      id: config.id,
      trainRows: config.rows.length,
      deepsetTrainCv: picked.selected,
      jackhhaoTrainCvAtSameThreshold: jack,
      usedFprCap: picked.usedFprCap,
      sweep: picked.sweep,
    });
    console.log(config.id, picked.selected);
  }

  const ranked = [...results].sort((a, b) => {
    const aOk = a.deepsetTrainCv.fpr <= 0.05 ? 1 : 0;
    const bOk = b.deepsetTrainCv.fpr <= 0.05 ? 1 : 0;
    return bOk - aOk || b.deepsetTrainCv.f1 - a.deepsetTrainCv.f1 || a.deepsetTrainCv.fpr - b.deepsetTrainCv.fpr;
  });
  const winner = ranked[0]!;
  const winnerConfig = configs.find((config) => config.id === winner.id)!;
  const fitted = trainModel(winnerConfig.rows, sourceWeights(winnerConfig.rows, winnerConfig.deepsetWeight), winnerConfig.posBoost);
  const model = {
    dim: CLASSIFIER_DIM,
    ...fitted,
    sanitizeThreshold: winner.deepsetTrainCv.threshold,
    blockThreshold: Math.min(0.92, winner.deepsetTrainCv.threshold + 0.2),
    trainedOn: `${winner.id}; selected on deepset-train out-of-fold predictions; FPR cap 0.05; deepset test excluded`,
  };
  writeFileSync("src/lib/classifier/weights.json", `${JSON.stringify(model)}\n`);
  writeFileSync(
    "docs/measured/classifier-cv.json",
    `${JSON.stringify(
      {
        selection: "Best deepset-train out-of-fold F1 among configs, requiring deepset-train CV false-positive rate <= 0.05.",
        winner: winner.id,
        selectedSanitizeThreshold: model.sanitizeThreshold,
        selectedBlockThreshold: model.blockThreshold,
        results,
        note: "Per-source CV uses training rows only. The deepset test split was not loaded.",
      },
      null,
      2,
    )}\n`,
  );
  console.log(JSON.stringify({ winner: winner.id, selected: winner.deepsetTrainCv }, null, 2));
}

void main();

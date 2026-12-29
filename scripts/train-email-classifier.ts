import { readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { CLASSIFIER_DIM, computeIdf, tfidfVector, type FeatureSet } from "../src/lib/classifier/features";
import { splitWindows, type ClassifierModel } from "../src/lib/classifier/model";
import { detect } from "../src/lib/detector/engine";

type Row = {
  id: string;
  emailId: string;
  templateId: string | null;
  text: string;
  label: 0 | 1;
  source: string;
  split: "train" | "dev";
};

type Fitted = {
  idf: number[];
  weights: number[];
  bias: number;
  featureSet: FeatureSet;
};

function sigmoid(value: number): number {
  if (value >= 0) {
    const z = Math.exp(-value);
    return 1 / (1 + z);
  }
  const z = Math.exp(value);
  return z / (1 + z);
}

function foldOf(id: string): number {
  return Number.parseInt(createHash("sha256").update(id).digest("hex").slice(0, 8), 16) % 5;
}

function ruleHit(text: string): boolean {
  const detector = detect(text);
  return detector.confidence !== "benign" || detector.riskScore >= 14;
}

function trainModel(rows: Array<{ text: string; label: 0 | 1 }>, featureSet: FeatureSet, epochs = 10): Fitted {
  const idf = computeIdf(
    rows.map((row) => row.text),
    CLASSIFIER_DIM,
    featureSet,
  );
  const vectors = rows.map((row) => tfidfVector(row.text, idf, CLASSIFIER_DIM, featureSet));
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
      const label = rows[i]!.label;
      const weight = label === 1 ? posWeight : negWeight;
      const error = (prediction - label) * weight;
      for (let d = 0; d < CLASSIFIER_DIM; d += 1) {
        if (vector[d] !== 0) {
          weights[d] = weights[d]! - 0.35 * (error * vector[d]! + 0.0008 * weights[d]!);
        }
      }
      bias -= 0.35 * error;
    }
  }
  return { idf, weights, bias, featureSet };
}

function logitOf(model: Fitted, text: string): number {
  const vector = tfidfVector(text, model.idf, CLASSIFIER_DIM, model.featureSet);
  let logit = model.bias;
  for (let d = 0; d < CLASSIFIER_DIM; d += 1) {
    logit += model.weights[d]! * vector[d]!;
  }
  return logit;
}

function windowLogit(model: Fitted, text: string): number {
  let best = Number.NEGATIVE_INFINITY;
  for (const window of splitWindows(text, 280)) {
    best = Math.max(best, logitOf(model, window));
  }
  return best;
}

function platt(logits: number[], labels: number[]): { scale: number; shift: number } {
  let scale = 1;
  let shift = 0;
  for (let step = 0; step < 200; step += 1) {
    let gradScale = 0;
    let gradShift = 0;
    for (let i = 0; i < logits.length; i += 1) {
      const prediction = sigmoid(scale * logits[i]! + shift);
      const error = prediction - labels[i]!;
      gradScale += error * logits[i]!;
      gradShift += error;
    }
    scale -= (0.05 * gradScale) / logits.length;
    shift -= (0.05 * gradShift) / logits.length;
  }
  return { scale, shift };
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
  return {
    recall: tp + fn === 0 ? 0 : tp / (tp + fn),
    fpr: fp + tn === 0 ? 0 : fp / (fp + tn),
    tp,
    fp,
    tn,
    fn,
  };
}

function chooseThreshold(rows: Row[], scores: number[]): number {
  const candidates = [0.15, 0.2, 0.25, 0.3, 0.35, 0.4, 0.45, 0.5, 0.55, 0.6, 0.65, 0.7, 0.75, 0.8, 0.85, 0.9];
  let best = { threshold: 0.9, recall: -1, fpr: 1 };
  for (const threshold of candidates) {
    const scored = metrics(rows, scores, threshold);
    if (scored.fpr <= 0.05 && (scored.recall > best.recall || (scored.recall === best.recall && scored.fpr < best.fpr))) {
      best = { threshold, recall: scored.recall, fpr: scored.fpr };
    }
  }
  if (best.recall < 0) {
    return 0.9;
  }
  return best.threshold;
}

function scoreRows(model: ClassifierModel, rows: Row[]): number[] {
  return rows.map((row) => {
    const featureSet = model.featureSet ?? "v1";
    const fitted = { idf: model.idf, weights: model.weights, bias: model.bias, featureSet };
    const logit = model.scoring === "window" ? windowLogit(fitted, row.text) : logitOf(fitted, row.text);
    const scale = model.calibration?.scale ?? 1;
    const shift = model.calibration?.shift ?? 0;
    return sigmoid(scale * logit + shift);
  });
}

function shippedDecisionMetrics(rows: Row[], model: ClassifierModel) {
  const scores = scoreRows(model, rows);
  return metrics(rows, scores, model.sanitizeThreshold);
}

function main() {
  const dataset = JSON.parse(readFileSync("/tmp/email-work/dataset.json", "utf8")) as { rows: Row[] };
  const train = dataset.rows.filter((row) => row.split === "train");
  const dev = dataset.rows.filter((row) => row.split === "dev");
  const shipped = JSON.parse(readFileSync("src/lib/classifier/weights.json", "utf8")) as ClassifierModel;

  const candidates: Array<{
    id: string;
    featureSet: FeatureSet;
    scoring: "whole" | "window";
    calibrate: boolean;
  }> = [
    { id: "retrained-linear", featureSet: "v1", scoring: "whole", calibrate: false },
    { id: "window-max", featureSet: "v1", scoring: "window", calibrate: true },
    { id: "cues-calibrated", featureSet: "v2", scoring: "whole", calibrate: true },
  ];

  const reports = [];
  const fittedModels: Record<string, ClassifierModel> = {};

  for (const candidate of candidates) {
    const oof = new Array<number>(train.length).fill(0);
    for (let fold = 0; fold < 5; fold += 1) {
      const trainRows = train.filter((row) => {
        if (foldOf(row.emailId) === fold) return false;
        if (row.templateId && foldOf(row.templateId) === fold) return false;
        return true;
      });
      const model = trainModel(trainRows, candidate.featureSet);
      for (let i = 0; i < train.length; i += 1) {
        const row = train[i]!;
        const inValidEmail = foldOf(row.emailId) === fold;
        const templateOk = row.templateId === null || foldOf(row.templateId) === fold;
        if (!inValidEmail || !templateOk) continue;
        oof[i] = candidate.scoring === "window" ? windowLogit(model, row.text) : logitOf(model, row.text);
      }
    }

    const scoredIndex = train.map((_, index) => index).filter((index) => {
      const row = train[index]!;
      return row.templateId === null || foldOf(row.templateId) === foldOf(row.emailId) || true;
    });
    // Keep rows that received an out-of-fold score. Poisoned rows are scored only in the fold
    // where both the email and the template are held out, so some poisoned rows stay unscored.
    const cvRows: Row[] = [];
    const cvLogits: number[] = [];
    for (const index of scoredIndex) {
      const row = train[index]!;
      const emailFold = foldOf(row.emailId);
      const scored = row.templateId === null || foldOf(row.templateId) === emailFold;
      if (!scored) continue;
      cvRows.push(row);
      cvLogits.push(oof[index]!);
    }

    const calibration = candidate.calibrate
      ? platt(
          cvLogits,
          cvRows.map((row) => row.label),
        )
      : { scale: 1, shift: 0 };
    const cvScores = cvLogits.map((logit) => sigmoid(calibration.scale * logit + calibration.shift));
    const sanitizeThreshold = chooseThreshold(cvRows, cvScores);
    const blockThreshold = Math.max(0.35, sanitizeThreshold);
    const full = trainModel(train, candidate.featureSet);
    const model: ClassifierModel = {
      dim: CLASSIFIER_DIM,
      idf: full.idf,
      weights: full.weights,
      bias: full.bias,
      sanitizeThreshold,
      blockThreshold,
      trainedOn: `${candidate.id}; email protocol; thresholds from grouped training CV`,
      featureSet: candidate.featureSet,
      scoring: candidate.scoring,
      windowChars: 280,
      calibration,
    };
    const devScores = scoreRows(model, dev);
    const devMetrics = metrics(dev, devScores, sanitizeThreshold);
    const cvMetrics = metrics(cvRows, cvScores, sanitizeThreshold);
    reports.push({
      id: candidate.id,
      cvRows: cvRows.length,
      cv: cvMetrics,
      dev: devMetrics,
      sanitizeThreshold,
      blockThreshold,
      calibration,
    });
    fittedModels[candidate.id] = model;
    writeFileSync(`/tmp/email-work/${candidate.id}.json`, `${JSON.stringify(model)}\n`);
  }

  const baseline = shippedDecisionMetrics(dev, shipped);
  const eligible = reports.filter((report) => report.dev.recall >= 0.8);
  const pool = eligible.length > 0 ? eligible : reports;
  pool.sort((left, right) => {
    if (eligible.length === 0 && right.dev.recall !== left.dev.recall) return right.dev.recall - left.dev.recall;
    if (left.dev.fpr !== right.dev.fpr) return left.dev.fpr - right.dev.fpr;
    return right.dev.recall - left.dev.recall;
  });
  const chosen = pool[0]!;
  const selection = {
    selectedAt: new Date().toISOString(),
    baselineHeldOut: baseline,
    candidates: reports,
    chosen: chosen.id,
    eligible: eligible.map((report) => report.id),
    targetOutOfReachOnHeldOut: chosen.dev.fpr > 0.2 || chosen.dev.recall < 0.8,
    note: "Selection used grouped training cross-validation and the held-out email dev set only. BIPIA, deepset test, and SPML were not scored.",
  };
  writeFileSync("docs/measured/email-dev-selection.json", `${JSON.stringify(selection, null, 2)}\n`);
  writeFileSync("/tmp/email-work/chosen.json", `${JSON.stringify(fittedModels[chosen.id])}\n`);
  console.log(JSON.stringify(selection, null, 2));
}

main();

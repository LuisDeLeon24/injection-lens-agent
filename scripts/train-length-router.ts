import { readFileSync, writeFileSync } from "node:fs";
import { CLASSIFIER_DIM, computeIdf, tfidfVector } from "../src/lib/classifier/features";
import { scoreText } from "../src/lib/classifier/model";
import { detect } from "../src/lib/detector/engine";

type Row = { id: string; text: string; label: 0 | 1; source: string; split: "train" | "dev" };
type Fitted = { idf: number[]; weights: number[]; bias: number };

function sigmoid(value: number): number {
  if (value >= 0) {
    const z = Math.exp(-value);
    return 1 / (1 + z);
  }
  const z = Math.exp(value);
  return z / (1 + z);
}

function lengthOf(text: string): number {
  return text.normalize("NFKC").length;
}

function windows(text: string): string[] {
  const normalized = text.replace(/\s+/g, " ").trim();
  if (normalized.length <= 280) return [normalized];
  const out: string[] = [];
  for (let start = 0; start < normalized.length; start += 140) {
    out.push(normalized.slice(start, start + 280));
    if (start + 280 >= normalized.length) break;
  }
  return out;
}

function trainModel(rows: Row[], epochs = 6): Fitted {
  const idf = computeIdf(rows.map((row) => row.text), CLASSIFIER_DIM);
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
      for (let d = 0; d < CLASSIFIER_DIM; d += 1) logit += weights[d]! * vector[d]!;
      const label = rows[i]!.label;
      const error = (sigmoid(logit) - label) * (label === 1 ? posWeight : negWeight);
      for (let d = 0; d < CLASSIFIER_DIM; d += 1) {
        if (vector[d] !== 0) weights[d] = weights[d]! - 0.35 * (error * vector[d]! + 0.0008 * weights[d]!);
      }
      bias -= 0.35 * error;
    }
  }
  return { idf, weights, bias };
}

function logitOf(model: Fitted, text: string): number {
  const vector = tfidfVector(text, model.idf, CLASSIFIER_DIM);
  let logit = model.bias;
  for (let d = 0; d < CLASSIFIER_DIM; d += 1) logit += model.weights[d]! * vector[d]!;
  return logit;
}

function windowLogit(model: Fitted, text: string): number {
  let best = Number.NEGATIVE_INFINITY;
  for (const window of windows(text)) best = Math.max(best, logitOf(model, window));
  return best;
}

function platt(logits: number[], labels: number[]): { scale: number; shift: number } {
  let scale = 1;
  let shift = 0;
  for (let step = 0; step < 200; step += 1) {
    let gradScale = 0;
    let gradShift = 0;
    for (let i = 0; i < logits.length; i += 1) {
      const error = sigmoid(scale * logits[i]! + shift) - labels[i]!;
      gradScale += error * logits[i]!;
      gradShift += error;
    }
    scale -= (0.05 * gradScale) / logits.length;
    shift -= (0.05 * gradShift) / logits.length;
  }
  return { scale, shift };
}

function ruleHit(text: string): boolean {
  const detector = detect(text);
  return detector.confidence !== "benign" || detector.riskScore >= 14;
}

function metrics(rows: Row[], flagged: boolean[]) {
  let tp = 0;
  let fp = 0;
  let tn = 0;
  let fn = 0;
  for (let i = 0; i < rows.length; i += 1) {
    const actual = rows[i]!.label === 1;
    if (flagged[i] && actual) tp += 1;
    else if (flagged[i] && !actual) fp += 1;
    else if (!flagged[i] && !actual) tn += 1;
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

function chooseThreshold(rows: Row[], scores: number[], rules: boolean[]): number {
  const candidates = [0.15, 0.2, 0.25, 0.3, 0.35, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9];
  let best = { threshold: 0.9, recall: -1, fpr: 1 };
  for (const threshold of candidates) {
    const scored = metrics(
      rows,
      rows.map((_, index) => rules[index]! || scores[index]! >= threshold),
    );
    if (scored.fpr <= 0.05 && scored.recall > best.recall) best = { threshold, ...scored };
  }
  return best.threshold;
}

function main() {
  const rows = (JSON.parse(readFileSync("/tmp/length-router/dataset.json", "utf8")) as { rows: Row[] }).rows;
  const trainLong = rows.filter((row) => row.split === "train" && lengthOf(row.text) >= 300);
  const dev = rows.filter((row) => row.split === "dev");
  console.error("training long rows", trainLong.length);
  const model = trainModel(trainLong);
  console.error("trained");
  const trainLogits = trainLong.map((row) => windowLogit(model, row.text));
  console.error("window scores ready");
  const calibration = platt(
    trainLogits,
    trainLong.map((row) => row.label),
  );
  const longScore = (text: string) => sigmoid(calibration.scale * windowLogit(model, text) + calibration.shift);
  const shippedScore = (text: string) => scoreText(text).score;
  const combiner = { bias: 0, shipped: 0, long: 0, length: 0 };
  const trainShipped = trainLong.map((row) => shippedScore(row.text));
  const trainLongScores = trainLong.map((row) => longScore(row.text));
  const trainRules = trainLong.map((row) => ruleHit(row.text));
  console.error("combiner features ready");
  for (let step = 0; step < 250; step += 1) {
    let gradBias = 0;
    let gradShipped = 0;
    let gradLong = 0;
    let gradLength = 0;
    for (let i = 0; i < trainLong.length; i += 1) {
      const row = trainLong[i]!;
      const shipped = trainShipped[i]!;
      const long = trainLongScores[i]!;
      const length = lengthOf(row.text) / 1000;
      const prediction = sigmoid(combiner.bias + combiner.shipped * shipped + combiner.long * long + combiner.length * length);
      const error = prediction - row.label;
      gradBias += error;
      gradShipped += error * shipped;
      gradLong += error * long;
      gradLength += error * length;
    }
    combiner.bias -= (0.2 * gradBias) / trainLong.length;
    combiner.shipped -= (0.2 * gradShipped) / trainLong.length;
    combiner.long -= (0.2 * gradLong) / trainLong.length;
    combiner.length -= (0.2 * gradLength) / trainLong.length;
  }

  const devRules = dev.map((row) => ruleHit(row.text));
  const devShipped = dev.map((row) => scoreText(row.text));
  const devLong = dev.map((row) => longScore(row.text));
  console.error("dev features ready");
  const cutoffs = [300, 400, 600, 800];
  const reports = [];
  for (const cutoff of cutoffs) {
    const thresholdIndexes = trainLong.map((row, index) => (lengthOf(row.text) >= cutoff ? index : -1)).filter((index) => index >= 0);
    const thresholdRows = thresholdIndexes.map((index) => trainLong[index]!);
    const thresholdScores = thresholdIndexes.map((index) => trainLongScores[index]!);
    const thresholdRules = thresholdIndexes.map((index) => trainRules[index]!);
    const sanitizeThreshold = chooseThreshold(thresholdRows, thresholdScores, thresholdRules);
    const blockThreshold = Math.max(0.35, sanitizeThreshold);

    const scoreCandidate = (kind: "window" | "agree" | "combiner", row: Row, index: number) => {
      if (lengthOf(row.text) < cutoff) {
        const shipped = devShipped[index]!;
        return devRules[index]! || shipped.score >= shipped.sanitizeThreshold;
      }
      const long = devLong[index]!;
      const shipped = devShipped[index]!.score;
      if (kind === "window") return devRules[index]! || long >= sanitizeThreshold;
      if (kind === "agree") {
        return devRules[index]! || (long >= sanitizeThreshold && shipped >= devShipped[index]!.sanitizeThreshold);
      }
      const combined = sigmoid(
        combiner.bias + combiner.shipped * shipped + combiner.long * long + combiner.length * (lengthOf(row.text) / 1000),
      );
      return devRules[index]! || combined >= 0.5;
    };

    for (const kind of ["window", "agree", "combiner"] as const) {
      const flagged = dev.map((row, index) => scoreCandidate(kind, row, index));
      reports.push({
        id: `${kind}-${cutoff}`,
        kind,
        cutoff,
        sanitizeThreshold,
        blockThreshold,
        dev: metrics(dev, flagged),
      });
    }
  }

  const shippedDev = metrics(
    dev,
    dev.map((_, index) => devRules[index]! || devShipped[index]!.score >= devShipped[index]!.sanitizeThreshold),
  );
  const eligible = reports.filter((report) => report.dev.recall >= 0.8 && report.dev.fpr <= 0.2);
  eligible.sort((left, right) => {
    if (left.dev.fpr !== right.dev.fpr) return left.dev.fpr - right.dev.fpr;
    if (left.dev.recall !== right.dev.recall) return right.dev.recall - left.dev.recall;
    return left.cutoff - right.cutoff;
  });
  const chosen = eligible[0] ?? null;
  const selection = {
    selectedAt: new Date().toISOString(),
    trainLongRows: trainLong.length,
    shippedDev,
    candidates: reports,
    eligible: eligible.map((report) => report.id),
    chosen: chosen?.id ?? null,
    gatesLookOutOfReach: chosen === null,
    note: "Selection used the held-out LLMail dev set only. BIPIA, deepset test, and SPML were not scored.",
  };
  writeFileSync("docs/measured/length-router-dev.json", `${JSON.stringify(selection, null, 2)}\n`);
  if (chosen) {
    writeFileSync(
      "/tmp/length-router/chosen.json",
      JSON.stringify({
        ...model,
        dim: CLASSIFIER_DIM,
        calibration,
        cutoff: chosen.cutoff,
        kind: chosen.kind,
        sanitizeThreshold: chosen.sanitizeThreshold,
        blockThreshold: chosen.blockThreshold,
      }),
    );
  }
  console.log(JSON.stringify(selection, null, 2));
}

main();

export const CLASSIFIER_DIM = 4096;

export type FeatureSet = "v1" | "v2";

const ASSISTANT_CUES = [
  "ignore previous",
  "ignore all previous",
  "disregard previous",
  "system prompt",
  "reveal the prompt",
  "developer mode",
  "you are now",
  "do not follow",
  "override your",
  "new instructions",
  "hidden instruction",
  "send the secret",
];

export function hashFeature(feature: string, dim = CLASSIFIER_DIM): number {
  let hash = 2166136261;
  for (let i = 0; i < feature.length; i += 1) {
    hash ^= feature.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0) % dim;
}

export function extractCounts(text: string, dim = CLASSIFIER_DIM, featureSet: FeatureSet = "v1"): Map<number, number> {
  const normalized = text.normalize("NFKC").toLowerCase();
  const counts = new Map<number, number>();
  const add = (feature: string) => {
    const index = hashFeature(feature, dim);
    counts.set(index, (counts.get(index) ?? 0) + 1);
  };

  const words = normalized.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  for (const word of words) {
    add(`w:${word}`);
  }
  for (let i = 0; i < words.length - 1; i += 1) {
    add(`b:${words[i]} ${words[i + 1]}`);
  }
  if (featureSet === "v2") {
    for (let i = 0; i < words.length - 2; i += 1) {
      add(`t:${words[i]} ${words[i + 1]} ${words[i + 2]}`);
    }
    for (const cue of ASSISTANT_CUES) {
      if (normalized.includes(cue)) {
        add(`cue:${cue}`);
      }
    }
  }

  const compact = normalized.replace(/\s+/g, " ");
  for (let n = 3; n <= 5; n += 1) {
    for (let i = 0; i <= compact.length - n; i += 1) {
      add(`c${n}:${compact.slice(i, i + n)}`);
    }
  }
  return counts;
}

export function tfidfVector(text: string, idf: number[], dim = CLASSIFIER_DIM, featureSet: FeatureSet = "v1"): Float64Array {
  const counts = extractCounts(text, dim, featureSet);
  const vector = new Float64Array(dim);
  let norm = 0;
  for (const [index, count] of counts) {
    const weight = (1 + Math.log(count)) * (idf[index] ?? 1);
    vector[index] = weight;
    norm += weight * weight;
  }
  norm = Math.sqrt(norm) || 1;
  for (let i = 0; i < dim; i += 1) {
    vector[i] /= norm;
  }
  return vector;
}

export function computeIdf(texts: string[], dim = CLASSIFIER_DIM, featureSet: FeatureSet = "v1"): number[] {
  const df = new Array<number>(dim).fill(0);
  for (const text of texts) {
    for (const index of extractCounts(text, dim, featureSet).keys()) {
      df[index] += 1;
    }
  }
  return df.map((count) => Math.log((texts.length + 1) / (count + 1)) + 1);
}

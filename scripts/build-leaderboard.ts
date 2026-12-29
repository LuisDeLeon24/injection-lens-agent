import { existsSync, readFileSync, writeFileSync } from "node:fs";

type Scores = {
  precision: number;
  recall: number;
  f1: number;
  falsePositiveRate: number;
};

type Row = {
  system: string;
  dataset: string;
  split: string;
  measured: true;
  trainedOnThatCorpus: boolean;
  note: string;
  scores: Scores;
};

function readJson<T>(file: string): T {
  return JSON.parse(readFileSync(file, "utf8")) as T;
}

function main() {
  const deepsetRules = readJson<{
    dataset: string;
    revision: string;
    rulesOnly: { test: { scores: Scores } };
  }>("docs/measured/public-corpus-eval.json");
  const deepsetShipped = readJson<{
    rulesPlusClassifier: { scores: Scores };
    scoringPass: number;
  }>("docs/measured/classifier-eval.json");
  const spml = readJson<{
    dataset: string;
    revision: string;
    rulesOnly: { scores: Scores };
    shipped: { scores: Scores };
  }>("docs/measured/spml-untouched-eval.json");

  const rows: Row[] = [
    {
      system: "Injection Lens rules-only",
      dataset: deepsetRules.dataset,
      split: "test",
      measured: true,
      trainedOnThatCorpus: false,
      note: "Frozen held-out deepset result. Rules-only baseline recall remains 1.7%. The test split was scored three times during development.",
      scores: deepsetRules.rulesOnly.test.scores,
    },
    {
      system: "Injection Lens shipped rules+classifier",
      dataset: deepsetRules.dataset,
      split: "test",
      measured: true,
      trainedOnThatCorpus: true,
      note: "Frozen shipped deepset result from scoring pass 3. The shipped config was chosen with project benign fixtures as a constraint. Not a new tuning pass.",
      scores: deepsetShipped.rulesPlusClassifier.scores,
    },
    {
      system: "Injection Lens rules-only",
      dataset: spml.dataset,
      split: "full snapshot",
      measured: true,
      trainedOnThatCorpus: false,
      note: "Untouched public test. Scored once. Not used for training or selection.",
      scores: spml.rulesOnly.scores,
    },
    {
      system: "Injection Lens shipped rules+classifier",
      dataset: spml.dataset,
      split: "full snapshot",
      measured: true,
      trainedOnThatCorpus: false,
      note: "Untouched public test of the frozen shipped model. Scored once.",
      scores: spml.shipped.scores,
    },
  ];

  if (existsSync("docs/measured/deepset-baseline-eval.json")) {
    const baseline = readJson<{
      system: string;
      dataset: string;
      split: string;
      trainedOnThatCorpus: boolean;
      note: string;
      scores: Scores;
    }>("docs/measured/deepset-baseline-eval.json");
    rows.push({
      system: baseline.system,
      dataset: baseline.dataset,
      split: baseline.split,
      measured: true,
      trainedOnThatCorpus: baseline.trainedOnThatCorpus,
      note: baseline.note,
      scores: baseline.scores,
    });
  }

  const report = {
    generatedAt: new Date().toISOString(),
    note: "Only systems actually run with the committed scripts are listed. Rival products are omitted because they were not measured here.",
    rows,
  };
  writeFileSync("docs/measured/leaderboard.json", `${JSON.stringify(report, null, 2)}\n`);
  console.log(`leaderboard rows: ${rows.length}`);
}

main();

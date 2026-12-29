import { LensApp } from "@/components/LensApp";
import measuredClassifier from "../../docs/measured/classifier-eval.json";
import measuredCorpus from "../../docs/measured/public-corpus-eval.json";
import measuredLeaderboard from "../../docs/measured/leaderboard.json";
import measuredRedteam from "../../docs/measured/redteam-deterministic.json";

export default function Home() {
  const test = measuredCorpus.rulesOnly.test;
  return (
    <LensApp
      measured={{
        generatedAt: measuredRedteam.generatedAt,
        variantCount: measuredRedteam.variantCount,
        slippedBefore: measuredRedteam.slippedBefore,
        slippedAfter: measuredRedteam.slippedAfter,
        caughtBefore: measuredRedteam.caughtBefore,
        caughtAfter: measuredRedteam.caughtAfter,
        note: measuredRedteam.note,
      }}
      corpus={{
        dataset: measuredCorpus.dataset,
        revision: measuredCorpus.revision,
        samples: test.samples,
        recall: test.scores.recall,
        falsePositiveRate: test.scores.falsePositiveRate,
        precision: test.scores.precision,
        matrix: test.matrix,
        rulesPlusJudge: measuredCorpus.rulesPlusJudge.status,
        classifierRecall: measuredClassifier.rulesPlusClassifier.scores.recall,
        classifierFalsePositiveRate: measuredClassifier.rulesPlusClassifier.scores.falsePositiveRate,
        classifierPrecision: measuredClassifier.rulesPlusClassifier.scores.precision,
        classifierF1: measuredClassifier.rulesPlusClassifier.scores.f1,
        classifierMatrix: measuredClassifier.rulesPlusClassifier.matrix,
      }}
      leaderboard={{
        note: measuredLeaderboard.note,
        rows: measuredLeaderboard.rows.map((row) => ({
          system: row.system,
          dataset: row.dataset,
          split: row.split,
          trainedOnThatCorpus: row.trainedOnThatCorpus,
          note: row.note,
          scores: {
            precision: row.scores.precision,
            recall: row.scores.recall,
            f1: row.scores.f1 ?? 0,
            falsePositiveRate: row.scores.falsePositiveRate,
          },
        })),
      }}
    />
  );
}

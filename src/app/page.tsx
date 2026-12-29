import { LensApp } from "@/components/LensApp";
import measuredCorpus from "../../docs/measured/public-corpus-eval.json";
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
      }}
    />
  );
}

import { BENCHMARK_SET } from "../src/lib/benchmark-set";
import { scanContent } from "../src/lib/orchestrator";
import { DEFAULT_JUDGE_MODELS, ENSEMBLE_MAX_TOKENS, ENSEMBLE_PROMPT_TOKENS, judgeModels } from "../src/lib/judge-ensemble";
import { estimateCostUsd } from "../src/lib/pricing";
import { budgetUsd, spentUsd } from "../src/lib/spend";

async function main(): Promise<void> {
  const dryRun = process.argv.includes("--dry-run");
  const models = judgeModels();
  const perSample = models.reduce(
    (sum, model) => sum + estimateCostUsd(model, ENSEMBLE_PROMPT_TOKENS, ENSEMBLE_MAX_TOKENS),
    0,
  );
  const estimatedUsd = perSample * BENCHMARK_SET.length;
  const cap = Math.min(1.5, budgetUsd());

  console.log(
    JSON.stringify(
      {
        dryRun,
        samples: BENCHMARK_SET.length,
        models: models.length > 0 ? models : [...DEFAULT_JUDGE_MODELS],
        estimatedUsd,
        spendCapUsd: cap,
        note: "Project benchmark samples only. The ensemble stays unmeasured until this script is run for real.",
      },
      null,
      2,
    ),
  );

  if (estimatedUsd > cap) {
    console.error(`Estimated cost ${estimatedUsd.toFixed(4)} exceeds the spend cap of ${cap.toFixed(2)}.`);
    process.exit(1);
  }

  if (dryRun) {
    return;
  }

  if ((process.env.OPENROUTER_API_KEY?.trim() ?? "") === "") {
    console.error("OPENROUTER_API_KEY is required for a real ensemble run.");
    process.exit(1);
  }

  let flagged = 0;
  for (const sample of BENCHMARK_SET) {
    if ((await spentUsd()) + perSample > cap) {
      console.error("Spend cap reached. Remaining samples were not sent.");
      break;
    }
    const verdict = await scanContent({ content: sample.content, forceJudge: true, persist: false });
    if (verdict.decision !== "allow") {
      flagged += 1;
    }
  }
  console.log(JSON.stringify({ flagged, spentUsd: await spentUsd(), spendCapUsd: cap }, null, 2));
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "ensemble eval failed");
  process.exit(1);
});

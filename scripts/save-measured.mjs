import { mkdir, writeFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";

await mkdir("docs/measured", { recursive: true });

const bench = spawnSync("npx", ["tsx", "scripts/benchmark.ts"], { encoding: "utf8" });
if (bench.status !== 0) {
  console.error(bench.stderr);
  process.exit(bench.status ?? 1);
}
const benchJson = bench.stdout.slice(bench.stdout.indexOf("{"), bench.stdout.lastIndexOf("}") + 1);
await writeFile("docs/measured/benchmark-rules.json", `${benchJson}\n`);

const red = spawnSync("npx", ["tsx", "-e", "import { runRedTeam } from './src/lib/redteam/run.ts'; console.log(JSON.stringify(runRedTeam(), null, 2));"], {
  encoding: "utf8",
});
if (red.status !== 0) {
  console.error(red.stderr);
  process.exit(red.status ?? 1);
}
await writeFile("docs/measured/redteam-deterministic.json", red.stdout);

console.log("saved docs/measured/benchmark-rules.json and docs/measured/redteam-deterministic.json");

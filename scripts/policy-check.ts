import { readFileSync } from "node:fs";
import { evaluateAction } from "../src/lib/action-guard/evaluate";
import { loadPolicy, resetPolicyCache, validatePolicy } from "../src/lib/policy";

function arg(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  if (index < 0) {
    return undefined;
  }
  return process.argv[index + 1];
}

function main(): void {
  const file = arg("--policy") ?? "policy/capability.json";
  const raw = JSON.parse(readFileSync(file, "utf8")) as unknown;
  const validated = validatePolicy(raw);
  if (!validated.ok) {
    process.stderr.write(`${validated.errors.join("\n")}\n`);
    process.exit(1);
  }
  if (!process.argv.includes("--dry-run")) {
    process.stdout.write(JSON.stringify({ ok: true, version: validated.policy.version }) + "\n");
    return;
  }
  resetPolicyCache();
  const loaded = loadPolicy(file);
  if (loaded.source !== "file") {
    process.stderr.write("Dry-run refused: policy did not load from the file.\n");
    process.exit(1);
  }
  const tool = arg("--tool") ?? "";
  const args = JSON.parse(arg("--args") ?? "{}") as Record<string, unknown>;
  const content = arg("--content") ?? "";
  const result = evaluateAction({
    tool,
    args,
    content,
    contentDecision: "allow",
    findings: [],
    issuePending: false,
  });
  process.stdout.write(JSON.stringify({ policyVersion: loaded.version, policyHash: loaded.hash, result }) + "\n");
}

main();

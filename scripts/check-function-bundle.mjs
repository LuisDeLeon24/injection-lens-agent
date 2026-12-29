import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";

const LIMIT_BYTES = 250 * 1024 * 1024;
const FORBIDDEN = [
  "spml-prompt-injection",
  "classifier-train.json",
  "deepset-prompt-injections.json",
  "docs/eval/",
  "node_modules/langchain/",
  "node_modules/@langchain/",
  "node_modules/ai/",
  "node_modules/openai/",
];

async function walk(dir) {
  const entries = await readdir(dir, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await walk(full)));
    } else if (entry.name.endsWith(".nft.json")) {
      files.push(full);
    }
  }
  return files;
}

const root = path.join(process.cwd(), ".next", "server", "app", "api");
const traces = await walk(root);
if (traces.length === 0) {
  console.error("check-function-bundle: no API function traces found. Run npm run build first.");
  process.exit(1);
}

let failed = false;
for (const tracePath of traces) {
  const trace = JSON.parse(await readFile(tracePath, "utf8"));
  const files = trace.files ?? [];
  const hits = files.filter((file) => FORBIDDEN.some((needle) => file.includes(needle)));
  let bytes = 0;
  for (const file of files) {
    const resolved = path.normalize(path.join(path.dirname(tracePath), file));
    try {
      bytes += (await stat(resolved)).size;
    } catch {
      // A missing traced file is reported by the size walk only when it exists.
    }
  }
  const rel = path.relative(process.cwd(), tracePath);
  console.log(`${rel}: ${(bytes / (1024 * 1024)).toFixed(2)} MiB traced`);
  if (hits.length > 0) {
    failed = true;
    console.error(`${rel} bundles eval data: ${hits.join(", ")}`);
  }
  if (bytes > LIMIT_BYTES) {
    failed = true;
    console.error(`${rel} is ${(bytes / (1024 * 1024)).toFixed(1)} MiB, over the 250 MiB Vercel function limit`);
  }
  if (rel.includes(`${path.sep}api${path.sep}actions${path.sep}`) || rel.includes(`${path.sep}api${path.sep}ctf${path.sep}`)) {
    const tracedPolicy = files.some((file) => file.replaceAll("\\", "/").endsWith("policy/capability.json"));
    if (!tracedPolicy) {
      failed = true;
      console.error(`${rel} does not trace policy/capability.json`);
    }
  }
}

if (failed) {
  process.exit(1);
}
console.log("check-function-bundle: API functions stay within the Vercel size limit and exclude eval snapshots");

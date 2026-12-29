import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const RISKS = [
  "LLM01:2025 Prompt Injection",
  "LLM02:2025 Sensitive Information Disclosure",
  "LLM03:2025 Supply Chain",
  "LLM04:2025 Data and Model Poisoning",
  "LLM05:2025 Improper Output Handling",
  "LLM06:2025 Excessive Agency",
  "LLM07:2025 System Prompt Leakage",
  "LLM08:2025 Vector and Embedding Weaknesses",
  "LLM09:2025 Misinformation",
  "LLM10:2025 Unbounded Consumption",
];

describe("OWASP LLM mapping", () => {
  it("maps every 2025 risk and cites only tests that exist", () => {
    const mapping = readFileSync("docs/owasp-llm-top-10.md", "utf8");
    for (const risk of RISKS) {
      expect(mapping).toContain(`## ${risk}`);
    }
    const citations = [...mapping.matchAll(/- `(tests\/[^`]+)` — ([^\n]+)/g)];
    expect(citations.length).toBeGreaterThan(10);
    for (const citation of citations) {
      const file = citation[1];
      const name = citation[2];
      if (!file || !name) {
        throw new Error("mapping citation is incomplete");
      }
      const source = readFileSync(file, "utf8");
      expect(source, `${file} is missing ${name}`).toContain(name);
    }
    expect(mapping).toContain("## LLM09:2025 Misinformation");
    expect(mapping).toMatch(/## LLM09:2025 Misinformation[\s\S]*Proving tests:\n- none/);
  });

  it("documents that the Vercel build applies migration 009 when Postgres is configured", () => {
    const readme = readFileSync("README.md", "utf8");
    expect(readme).toContain("migrations/009_rag_scans.sql");
    expect(readme).toContain("scripts/migrate.mjs");
    expect(readme).toMatch(/DATABASE_URL/);
    expect(readme).toContain("DATABASE_URL_UNPOOLED");
    const pkg = JSON.parse(readFileSync("package.json", "utf8")) as { engines?: { node?: string } };
    expect(pkg.engines?.node).toMatch(/22/);
  });
});

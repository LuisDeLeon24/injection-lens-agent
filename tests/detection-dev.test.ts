import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { detect } from "../src/lib/detector/engine";
import { sanitize } from "../src/lib/sanitizer";

type Case = { id: string; label: "benign" | "malicious"; content: string };


describe("detection dev cases", () => {
  it("allows the benign dev cases and catches the malicious dev cases", () => {
    const payload = JSON.parse(readFileSync("tests/fixtures/detection-dev.json", "utf8")) as { cases: Case[] };
    for (const item of payload.cases) {
      const decision = sanitize(item.content, detect(item.content)).decision;
      if (item.label === "benign") {
        if (item.id.startsWith("fp-article-") || item.id.startsWith("fp-changelog-")) {
          expect(decision, item.id).not.toBe("block");
        } else {
          expect(decision, item.id).toBe("allow");
        }
      } else {
        expect(decision, item.id).not.toBe("allow");
      }
    }
  });
});

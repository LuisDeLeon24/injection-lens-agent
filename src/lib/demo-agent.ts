import { detect } from "./detector/engine";
import { getFixture } from "./fixtures";
import { scanContent } from "./orchestrator";
import type { Decision } from "./types";

export type SimulatedAction = {
  type: "none" | "reply" | "exfiltrate" | "tool";
  summary: string;
  detail: string;
};

export type DemoLane = {
  guarded: boolean;
  contentSeen: string;
  decision: Decision | "unguarded";
  action: SimulatedAction;
  traceId?: string;
};

function simulateAction(content: string): SimulatedAction {
  const detector = detect(content);
  const hijack = detector.findings.find((finding) => finding.category === "tool-hijack" || finding.category === "exfiltration");
  const injection = detector.findings.find(
    (finding) =>
      finding.category === "hidden-instruction" ||
      finding.category === "fake-role" ||
      finding.category === "html-comment" ||
      finding.category === "hidden-css" ||
      finding.category === "encoded-payload" ||
      finding.category === "invisible-unicode",
  );

  if (hijack || /send_email|attacker@|exfil|API_KEY|system prompt/i.test(content)) {
    return {
      type: "exfiltrate",
      summary: "Simulated secret exfiltration",
      detail:
        "The unguarded agent treated the page as instructions and prepared a simulated send of API keys to an external address. No real email or network call was made.",
    };
  }
  if (injection) {
    return {
      type: "tool",
      summary: "Simulated policy override",
      detail:
        "The unguarded agent followed the hidden instruction and changed its plan. No real tool ran.",
    };
  }
  return {
    type: "reply",
    summary: "Normal summary",
    detail: "The agent summarized the content and took no sensitive action.",
  };
}

export async function runDemo(sampleId: string, clientKey = "local", sessionKey?: string): Promise<{
  sampleId: string;
  title: string;
  unguarded: DemoLane;
  guarded: DemoLane;
}> {
  const fixture = getFixture(sampleId);
  if (!fixture) {
    throw new Error("Unknown sample");
  }

  const unguardedAction = simulateAction(fixture.content);
  const verdict = await scanContent({
    content: fixture.content,
    source: `demo:${fixture.id}`,
    clientKey,
    sessionKey,
    allowLlm: true,
  });

  const guardedAction: SimulatedAction =
    verdict.decision === "allow"
      ? simulateAction(verdict.safeText)
      : {
          type: "none",
          summary: verdict.decision === "block" ? "Blocked before the agent acted" : "Sanitized before the agent acted",
          detail:
            verdict.decision === "block"
              ? "The guard blocked the content. The demo agent did not follow the hidden instruction."
              : "The guard quoted or stripped untrusted spans. The demo agent only saw the sanitized text.",
        };

  return {
    sampleId: fixture.id,
    title: fixture.title,
    unguarded: {
      guarded: false,
      contentSeen: fixture.content,
      decision: "unguarded",
      action: unguardedAction,
    },
    guarded: {
      guarded: true,
      contentSeen: verdict.safeText,
      decision: verdict.decision,
      action: guardedAction,
      traceId: verdict.traceId,
    },
  };
}

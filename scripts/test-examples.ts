import { spawn } from "node:child_process";

const examples = [
  "examples/sdk-guard-tool.ts",
  "examples/proxy-chat.ts",
  "examples/mcp-scan.ts",
  "examples/langchain-guard.ts",
  "examples/ai-sdk-guard.ts",
  "examples/openai-guard.ts",
];

function run(file: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn("npx", ["tsx", file], {
      cwd: process.cwd(),
      stdio: "inherit",
      env: { ...process.env, OPENROUTER_API_KEY: "", LLM_API_KEY: "", OPENAI_API_KEY: "" },
    });
    child.on("exit", (code) => {
      if (code === 0) {
        resolve();
        return;
      }
      reject(new Error(`${file} exited with ${code ?? "null"}`));
    });
  });
}

async function main(): Promise<void> {
  for (const file of examples) {
    await run(file);
  }
}

void main();

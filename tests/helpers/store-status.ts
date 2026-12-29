import { GET as health } from "../../src/app/api/health/route";
import { handleMcpMessage } from "../../src/mcp/server";
import Home from "../../src/app/page";

async function main() {
  const healthResponse = await health();
  const healthBody = await healthResponse.json();
  const mcp = await handleMcpMessage({
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: { name: "scan", arguments: { content: "hello" } },
  });
  const page = await Home();
  process.stdout.write(
    JSON.stringify({
      healthStatus: healthResponse.status,
      healthBody,
      mcp,
      pageNotice: JSON.stringify(page).includes("storeUnavailable"),
    }),
  );
}

void main().then(() => process.exit(0));

import { POST as actions } from "../../src/app/api/actions/route";
import { POST as grant } from "../../src/app/api/approvals/grant/route";
import { POST as scan } from "../../src/app/api/scan/route";

async function main() {
  const scanResponse = await scan(
    new Request("http://lens.local/api/scan", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ content: "hello" }),
    }),
  );
  const grantResponse = await grant(
    new Request("http://lens.local/api/approvals/grant", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ pendingId: "missing", decision: "grant" }),
    }),
  );
  const actionResponse = await actions(
    new Request("http://lens.local/api/actions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        tool: "send_email",
        args: { to: "analyst@northwind.example", body: "Please review invoice 1842." },
        content: "hello",
      }),
    }),
  );
  process.stdout.write(
    JSON.stringify({
      scanStatus: scanResponse.status,
      scanBody: await scanResponse.json(),
      actionStatus: actionResponse.status,
      actionBody: await actionResponse.json(),
      grantStatus: grantResponse.status,
      grantText: await grantResponse.text(),
    }),
  );
}

void main().then(() => process.exit(0));

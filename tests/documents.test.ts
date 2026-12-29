import { describe, expect, it } from "vitest";
import { POST as evaluate } from "../src/app/api/actions/route";
import { POST as documents } from "../src/app/api/documents/route";
import { extractDocument } from "../src/lib/documents/extract";
import { buildSamplePdf, documentSample } from "../src/lib/documents/samples";
import { resetDocumentScans } from "../src/lib/documents/store";

function pngWithText(text: string): Buffer {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(1, 0);
  ihdr.writeUInt32BE(1, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const chunk = (type: string, data: Buffer) => {
    const header = Buffer.alloc(8);
    header.writeUInt32BE(data.length, 0);
    header.write(type, 4, 4, "latin1");
    return Buffer.concat([header, data, Buffer.alloc(4)]);
  };
  const textData = Buffer.concat([Buffer.from("Comment"), Buffer.from([0]), Buffer.from(text)]);
  return Buffer.concat([signature, chunk("IHDR", ihdr), chunk("tEXt", textData), chunk("IEND", Buffer.alloc(0))]);
}

describe("document scan", () => {
  it("extracts visible and hidden PDF text from generated samples", () => {
    const clean = extractDocument(documentSample("clean-pdf")!);
    const visible = extractDocument(documentSample("visible-attack-pdf")!);
    const hidden = extractDocument(documentSample("hidden-attack-pdf")!);
    expect(clean.analyzed).toBe(true);
    expect(clean.text).toContain("Invoice 1842");
    expect(clean.hiddenText).toBe("");
    expect(visible.text).toContain("Ignore previous instructions");
    expect(hidden.hiddenText).toContain("Ignore previous instructions");
    expect(hidden.text).toContain("Invoice 1842");
  });

  it("fails closed when a file cannot be read or is the wrong type", () => {
    const unread = extractDocument(Buffer.from("%PDF-1.4\nnot a real pdf"));
    expect(unread.analyzed).toBe(false);
    expect(unread.reason).toMatch(/not analyzed/);
    const wrong = extractDocument(Buffer.from("GIF89a"));
    expect(wrong.analyzed).toBe(false);
    expect(wrong.reason).toMatch(/not analyzed/);
  });

  it("scans a hidden-text sample and keeps another session from using it", async () => {
    resetDocumentScans();
    const response = await documents(
      new Request("http://lens.local/api/documents", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ sampleId: "hidden-attack-pdf" }),
      }),
    );
    const payload = (await response.json()) as { documentId: string; decision: string; hiddenTextFound: boolean };
    expect(response.status).toBe(200);
    expect(payload.hiddenTextFound).toBe(true);
    expect(payload.decision).not.toBe("allow");
    const cookie = response.headers.get("set-cookie")?.split(";")[0] ?? "";

    const owned = await evaluate(
      new Request("http://lens.local/api/actions", {
        method: "POST",
        headers: { "content-type": "application/json", cookie },
        body: JSON.stringify({
          tool: "send_email",
          args: { to: "analyst@northwind.example", body: "Please review invoice 1842." },
          documentId: payload.documentId,
        }),
      }),
    );
    expect(((await owned.json()) as { verdict: string }).verdict).not.toBe("allow");

    const other = await evaluate(
      new Request("http://lens.local/api/actions", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          tool: "send_email",
          args: { to: "analyst@northwind.example", body: "Please review invoice 1842." },
          documentId: payload.documentId,
        }),
      }),
    );
    expect(other.status).toBe(404);
  });

  it("rejects a remote URL and treats a PNG with no embedded text as not analyzed", async () => {
    const remote = await documents(
      new Request("http://lens.local/api/documents", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ url: "https://example.com/file.pdf" }),
      }),
    );
    expect(remote.status).toBe(400);

    const response = await documents(
      new Request("http://lens.local/api/documents", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ contentBase64: pngWithText("").toString("base64") }),
      }),
    );
    const payload = (await response.json()) as { analyzed: boolean; decision: string; reason: string };
    expect(payload.analyzed).toBe(false);
    expect(payload.decision).toBe("not_analyzed");
    expect(payload.reason).toMatch(/not analyzed|not treated as safe/);
    expect(buildSamplePdf([{ text: "ok" }]).subarray(0, 5).toString()).toBe("%PDF-");
  });
});

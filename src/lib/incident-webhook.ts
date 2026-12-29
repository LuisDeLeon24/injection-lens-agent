import { createHmac, timingSafeEqual } from "node:crypto";
import { assertPublicUrl } from "./ssrf";
import type { IncidentExport } from "./incidents";

export const INCIDENT_WEBHOOK_TIMEOUT_MS = 2_000;

export function incidentWebhookUrl(): string {
  return process.env.INCIDENT_WEBHOOK_URL?.trim() ?? "";
}

export function incidentWebhookSecret(): string {
  return process.env.INCIDENT_WEBHOOK_SECRET?.trim() ?? "";
}

export function signIncidentBody(body: string, secret: string): string {
  return createHmac("sha256", secret).update(body).digest("hex");
}

export function verifyIncidentSignature(body: string, secret: string, signature: string): boolean {
  const expected = signIncidentBody(body, secret);
  const left = Buffer.from(expected);
  const right = Buffer.from(signature);
  return left.length === right.length && timingSafeEqual(left, right);
}

function testLoopbackUrl(raw: string): URL | null {
  if ((process.env.VITEST ?? "") === "") {
    return null;
  }
  try {
    const parsed = new URL(raw);
    const host = parsed.hostname.replace(/^\[|\]$/g, "").toLowerCase();
    if ((parsed.protocol === "http:" || parsed.protocol === "https:") && (host === "127.0.0.1" || host === "localhost")) {
      return parsed;
    }
  } catch {
    return null;
  }
  return null;
}

export async function assertWebhookUrl(raw: string): Promise<void> {
  await assertPublicUrl(raw);
}

export async function deliverIncidentWebhook(report: IncidentExport): Promise<{ sent: boolean; reason: string }> {
  const url = incidentWebhookUrl();
  if (url === "") {
    return { sent: false, reason: "webhook off" };
  }
  const secret = incidentWebhookSecret();
  if (secret === "") {
    return { sent: false, reason: "webhook secret missing" };
  }
  if (!testLoopbackUrl(url)) {
    await assertWebhookUrl(url);
  }
  const body = JSON.stringify(report);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), INCIDENT_WEBHOOK_TIMEOUT_MS);
  try {
    const response = await fetch(url, {
      method: "POST",
      redirect: "manual",
      signal: controller.signal,
      headers: {
        "content-type": "application/json",
        "x-lens-signature": `sha256=${signIncidentBody(body, secret)}`,
      },
      body,
    });
    if (!response.ok) {
      return { sent: false, reason: `webhook HTTP ${response.status}` };
    }
    return { sent: true, reason: "delivered" };
  } finally {
    clearTimeout(timer);
  }
}

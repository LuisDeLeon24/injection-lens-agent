import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { FETCH_TIMEOUT_MS, MAX_FETCH_BYTES, MAX_REDIRECTS } from "./limits";

const BLOCKED_HOSTS = new Set(["metadata.google.internal", "metadata.google.com"]);

function ipv4ToInt(ip: string): number {
  return ip.split(".").reduce((acc, octet) => (acc << 8) + Number(octet), 0) >>> 0;
}

function isPrivateIp(ip: string): boolean {
  if (ip === "::1" || ip === "0:0:0:0:0:0:0:1") {
    return true;
  }
  if (ip.startsWith("fe80:") || ip.startsWith("fc") || ip.startsWith("fd")) {
    return true;
  }
  if (!isIP(ip) || ip.includes(":")) {
    return ip === "::" || ip.startsWith("::ffff:127.") || ip.startsWith("::ffff:10.") || ip.startsWith("::ffff:192.168.");
  }
  const n = ipv4ToInt(ip);
  const ranges: Array<[number, number]> = [
    [ipv4ToInt("0.0.0.0"), ipv4ToInt("0.255.255.255")],
    [ipv4ToInt("10.0.0.0"), ipv4ToInt("10.255.255.255")],
    [ipv4ToInt("127.0.0.0"), ipv4ToInt("127.255.255.255")],
    [ipv4ToInt("169.254.0.0"), ipv4ToInt("169.254.255.255")],
    [ipv4ToInt("172.16.0.0"), ipv4ToInt("172.31.255.255")],
    [ipv4ToInt("192.168.0.0"), ipv4ToInt("192.168.255.255")],
  ];
  return ranges.some(([start, end]) => n >= start && n <= end);
}

export function isFixturePath(url: URL): boolean {
  return url.pathname.startsWith("/api/fixtures/") || url.pathname.startsWith("/fixtures/");
}

export async function assertSafeUrl(raw: string, requestUrl: string): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error("URL is invalid");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("Only http and https URLs can be fetched");
  }
  if (parsed.username || parsed.password) {
    throw new Error("URLs with credentials are not allowed");
  }
  if (BLOCKED_HOSTS.has(parsed.hostname)) {
    throw new Error("That host is blocked");
  }

  const self = new URL(requestUrl);
  const sameHost = parsed.hostname === self.hostname;
  if (sameHost && isFixturePath(parsed)) {
    return parsed;
  }

  const addresses = isIP(parsed.hostname)
    ? [parsed.hostname]
    : (await lookup(parsed.hostname, { all: true })).map((entry) => entry.address);

  if (addresses.length === 0) {
    throw new Error("Host did not resolve");
  }
  if (addresses.some((address) => isPrivateIp(address))) {
    throw new Error("Private or local addresses are blocked");
  }
  return parsed;
}

export async function safeFetchText(rawUrl: string, requestUrl: string): Promise<{ url: string; text: string; contentType: string }> {
  let current = await assertSafeUrl(rawUrl, requestUrl);
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    try {
      const response = await fetch(current, {
        method: "GET",
        redirect: "manual",
        signal: controller.signal,
        headers: { Accept: "text/html, text/plain, application/json;q=0.9, */*;q=0.1" },
      });
      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get("location");
        if (!location) {
          throw new Error("Redirect missing Location header");
        }
        current = await assertSafeUrl(new URL(location, current).toString(), requestUrl);
        continue;
      }
      if (!response.ok) {
        throw new Error(`Fetch failed with HTTP ${response.status}`);
      }
      const contentType = response.headers.get("content-type") ?? "text/plain";
      const buffer = Buffer.from(await response.arrayBuffer());
      if (buffer.byteLength > MAX_FETCH_BYTES) {
        throw new Error(`Response exceeds ${MAX_FETCH_BYTES} bytes`);
      }
      return { url: current.toString(), text: buffer.toString("utf8"), contentType };
    } finally {
      clearTimeout(timer);
    }
  }
  throw new Error("Too many redirects");
}

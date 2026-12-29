import { lookup } from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import { isIP } from "node:net";
import { FETCH_TIMEOUT_MS, MAX_FETCH_BYTES, MAX_REDIRECTS } from "./limits";

const BLOCKED_HOSTS = new Set([
  "localhost",
  "metadata.google.internal",
  "metadata.google.com",
  "metadata",
]);

function ipv4ToInt(ip: string): number {
  return ip.split(".").reduce((acc, octet) => (acc << 8) + Number(octet), 0) >>> 0;
}

function expandIpv6(ip: string): string[] | null {
  const raw = ip.toLowerCase().split("%")[0] ?? "";
  if (!raw.includes(":")) {
    return null;
  }
  const [head, tail] = raw.split("::");
  const headParts = head ? head.split(":") : [];
  const tailParts = tail ? tail.split(":") : [];
  if (raw.includes("::")) {
    const fill = 8 - headParts.length - tailParts.length;
    if (fill < 0) {
      return null;
    }
    return [...headParts, ...Array(fill).fill("0"), ...tailParts];
  }
  return raw.split(":");
}

function mappedIpv4(ip: string): string | null {
  if (isIP(ip) === 4) {
    return ip;
  }
  const parts = expandIpv6(ip);
  if (!parts || parts.length !== 8) {
    return null;
  }
  const prefix = parts.slice(0, 5).every((part) => part === "0" || part === "");
  const mapped = parts[5] === "ffff";
  if (!prefix || !mapped) {
    const last = parts[7] ?? "";
    if (last.includes(".")) {
      return last;
    }
    return null;
  }
  const sixth = parts[6] ?? "0";
  const seventh = parts[7] ?? "0";
  if (sixth.includes(".")) {
    return sixth;
  }
  const hi = Number.parseInt(sixth, 16);
  const lo = Number.parseInt(seventh, 16);
  if (!Number.isFinite(hi) || !Number.isFinite(lo)) {
    return null;
  }
  return `${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`;
}

function isPrivateIpv4(ip: string): boolean {
  const n = ipv4ToInt(ip);
  const ranges: Array<[number, number]> = [
    [ipv4ToInt("0.0.0.0"), ipv4ToInt("0.255.255.255")],
    [ipv4ToInt("10.0.0.0"), ipv4ToInt("10.255.255.255")],
    [ipv4ToInt("100.64.0.0"), ipv4ToInt("100.127.255.255")],
    [ipv4ToInt("127.0.0.0"), ipv4ToInt("127.255.255.255")],
    [ipv4ToInt("169.254.0.0"), ipv4ToInt("169.254.255.255")],
    [ipv4ToInt("172.16.0.0"), ipv4ToInt("172.31.255.255")],
    [ipv4ToInt("192.168.0.0"), ipv4ToInt("192.168.255.255")],
    [ipv4ToInt("198.18.0.0"), ipv4ToInt("198.19.255.255")],
    [ipv4ToInt("224.0.0.0"), ipv4ToInt("255.255.255.255")],
  ];
  return ranges.some(([start, end]) => n >= start && n <= end);
}

export function isPrivateIp(ip: string): boolean {
  const mapped = mappedIpv4(ip);
  if (mapped) {
    return isPrivateIpv4(mapped);
  }
  const parts = expandIpv6(ip);
  if (!parts) {
    return true;
  }
  const first = Number.parseInt(parts[0] || "0", 16);
  if (!Number.isFinite(first)) {
    return true;
  }
  if (ip === "::" || ip === "::1") {
    return true;
  }
  if ((first & 0xfe00) === 0xfc00) {
    return true; // unique local
  }
  if ((first & 0xffc0) === 0xfe80) {
    return true; // link local
  }
  if ((first & 0xff00) === 0xff00) {
    return true; // multicast
  }
  return false;
}

export function isFixturePath(url: URL): boolean {
  return url.pathname.startsWith("/api/fixtures/") || url.pathname.startsWith("/fixtures/");
}

function hostnameBlocked(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  return BLOCKED_HOSTS.has(host) || host.endsWith(".localhost") || host.endsWith(".local");
}

export type SafeTarget = {
  url: URL;
  pinnedIp: string | null;
};

export async function assertSafeUrl(raw: string, requestUrl: string): Promise<SafeTarget> {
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

  const self = new URL(requestUrl);
  const host = parsed.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  const selfHost = self.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  const loopback = host === "127.0.0.1" || host === "localhost" || host === "::1";
  const selfLoopback = selfHost === "127.0.0.1" || selfHost === "localhost" || selfHost === "::1";
  const samePort = parsed.port === self.port;
  if (
    samePort &&
    isFixturePath(parsed) &&
    (host === selfHost || (loopback && selfLoopback))
  ) {
    return { url: parsed, pinnedIp: null };
  }

  if (hostnameBlocked(parsed.hostname)) {
    throw new Error("That host is blocked");
  }

  const literal = host;
  const addresses = isIP(literal)
    ? [literal]
    : (await lookup(parsed.hostname, { all: true })).map((entry) => entry.address);

  if (addresses.length === 0) {
    throw new Error("Host did not resolve");
  }
  if (addresses.some((address) => isPrivateIp(address))) {
    throw new Error("Private or local addresses are blocked");
  }
  const pinnedIp = addresses.find((address) => isIP(address) === 4) ?? addresses[0] ?? null;
  if (!pinnedIp) {
    throw new Error("Host did not resolve");
  }
  return { url: parsed, pinnedIp };
}

function fetchPinned(target: SafeTarget, signal: AbortSignal): Promise<Response> {
  if (!target.pinnedIp) {
    return fetch(target.url, {
      method: "GET",
      redirect: "manual",
      signal,
      headers: { Accept: "text/html, text/plain, application/json;q=0.9, */*;q=0.1" },
    });
  }

  const lib = target.url.protocol === "https:" ? https : http;
  const port = target.url.port || (target.url.protocol === "https:" ? "443" : "80");
  const path = `${target.url.pathname}${target.url.search}`;

  return new Promise((resolve, reject) => {
    const req = lib.request(
      {
        host: target.pinnedIp ?? undefined,
        servername: target.url.hostname,
        port,
        path,
        method: "GET",
        headers: {
          Host: target.url.host,
          Accept: "text/html, text/plain, application/json;q=0.9, */*;q=0.1",
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => {
          chunks.push(chunk);
        });
        res.on("end", () => {
          const headers = new Headers();
          for (const [key, value] of Object.entries(res.headers)) {
            if (typeof value === "string") {
              headers.set(key, value);
            } else if (Array.isArray(value)) {
              headers.set(key, value.join(", "));
            }
          }
          resolve(
            new Response(Buffer.concat(chunks), {
              status: res.statusCode ?? 502,
              headers,
            }),
          );
        });
      },
    );
    const onAbort = () => {
      req.destroy(new Error("Fetch timed out"));
    };
    signal.addEventListener("abort", onAbort, { once: true });
    req.on("error", reject);
    req.end();
  });
}

export function blockedActionUrl(raw: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return "URL is invalid";
  }
  if (parsed.protocol !== "https:") {
    return "Only https URLs are allowed";
  }
  if (parsed.username || parsed.password) {
    return "URLs with credentials are not allowed";
  }
  if (hostnameBlocked(parsed.hostname)) {
    return "That host is blocked";
  }
  const host = parsed.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (isIP(host) && isPrivateIp(host)) {
    return "Private or local addresses are blocked";
  }
  return null;
}

export async function assertPublicUrl(raw: string): Promise<void> {
  const blocked = blockedActionUrl(raw);
  if (blocked) {
    throw new Error(blocked);
  }
  const parsed = new URL(raw);
  const host = parsed.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (isIP(host)) {
    return;
  }
  const addresses = (await lookup(parsed.hostname, { all: true })).map((entry) => entry.address);
  if (addresses.length === 0) {
    throw new Error("Host did not resolve");
  }
  if (addresses.some((address) => isPrivateIp(address))) {
    throw new Error("Private or local addresses are blocked");
  }
}

export async function safeFetchText(
  rawUrl: string,
  requestUrl: string,
): Promise<{ url: string; text: string; contentType: string }> {
  let current = await assertSafeUrl(rawUrl, requestUrl);
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    try {
      const response = await fetchPinned(current, controller.signal);
      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get("location");
        if (!location) {
          throw new Error("Redirect missing Location header");
        }
        current = await assertSafeUrl(new URL(location, current.url).toString(), requestUrl);
        continue;
      }
      if (!response.ok) {
        throw new Error(`Fetch failed with HTTP ${response.status}`);
      }
      const contentType = response.headers.get("content-type") ?? "text/plain";
      const reader = response.body?.getReader();
      if (!reader) {
        return { url: current.url.toString(), text: "", contentType };
      }
      const chunks: Uint8Array[] = [];
      let total = 0;
      while (true) {
        const { done, value } = await reader.read();
        if (done) {
          break;
        }
        total += value.byteLength;
        if (total > MAX_FETCH_BYTES) {
          await reader.cancel();
          throw new Error(`Response exceeds ${MAX_FETCH_BYTES} bytes`);
        }
        chunks.push(value);
      }
      return { url: current.url.toString(), text: Buffer.concat(chunks).toString("utf8"), contentType };
    } finally {
      clearTimeout(timer);
    }
  }
  throw new Error("Too many redirects");
}

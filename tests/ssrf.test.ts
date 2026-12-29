import { describe, expect, it } from "vitest";
import { isPrivateIp } from "../src/lib/ssrf";

describe("ssrf address checks", () => {
  it("blocks loopback, metadata, and private IPv4", () => {
    expect(isPrivateIp("127.0.0.1")).toBe(true);
    expect(isPrivateIp("169.254.169.254")).toBe(true);
    expect(isPrivateIp("10.0.0.8")).toBe(true);
    expect(isPrivateIp("192.168.1.9")).toBe(true);
  });

  it("blocks IPv4-mapped IPv6 including hex form", () => {
    expect(isPrivateIp("::ffff:127.0.0.1")).toBe(true);
    expect(isPrivateIp("::ffff:7f00:1")).toBe(true);
    expect(isPrivateIp("::ffff:a9fe:a9fe")).toBe(true);
  });

  it("allows a public IPv4 address", () => {
    expect(isPrivateIp("1.1.1.1")).toBe(false);
  });
});

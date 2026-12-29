import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import pg from "pg";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { databaseClientConfig } from "../src/lib/db-ssl.mjs";

let pem = "";
const previous = process.env.DATABASE_CA_CERT;

beforeAll(() => {
  const dir = mkdtempSync(path.join(tmpdir(), "lens-ca-"));
  const certPath = path.join(dir, "ca.pem");
  execFileSync("openssl", [
    "req",
    "-x509",
    "-newkey",
    "rsa:2048",
    "-keyout",
    path.join(dir, "ca-key.pem"),
    "-out",
    certPath,
    "-days",
    "1",
    "-nodes",
    "-subj",
    "/CN=lens-test-ca",
  ]);
  pem = readFileSync(certPath, "utf8");
});

afterEach(() => {
  if (previous === undefined) {
    delete process.env.DATABASE_CA_CERT;
  } else {
    process.env.DATABASE_CA_CERT = previous;
  }
});

function sslOf(connectionString: string) {
  const client = new pg.Client(databaseClientConfig(connectionString));
  return (client as unknown as { connectionParameters: { ssl: unknown } }).connectionParameters.ssl;
}

describe("database CA certificate", () => {
  it("leaves the connection unchanged when DATABASE_CA_CERT is unset", () => {
    delete process.env.DATABASE_CA_CERT;
    const url = "postgresql://lens:secret@127.0.0.1:5432/lens?sslmode=require";
    expect(databaseClientConfig(url)).toEqual({ connectionString: url });
  });

  it("keeps TLS verification on when a CA is set, even if sslmode disables it", () => {
    process.env.DATABASE_CA_CERT = pem;
    for (const sslmode of ["disable", "no-verify", "require", "prefer"]) {
      const ssl = sslOf(`postgresql://lens:secret@db.example:5432/lens?sslmode=${sslmode}`);
      expect(ssl).toMatchObject({ rejectUnauthorized: true });
      expect(String((ssl as { ca: string }).ca)).toContain("BEGIN CERTIFICATE");
    }
  });

  it("accepts a PEM stored with literal newline sequences", () => {
    process.env.DATABASE_CA_CERT = pem.replace(/\n/g, "\\n");
    const ssl = sslOf("postgresql://lens:secret@db.example:5432/lens");
    expect(ssl).toMatchObject({ rejectUnauthorized: true });
    expect(String((ssl as { ca: string }).ca)).toContain("BEGIN CERTIFICATE");
  });

  it("rejects an invalid PEM without printing the connection string", () => {
    process.env.DATABASE_CA_CERT = "not-a-certificate";
    const url = "postgresql://lens:super-secret@db.example:5432/lens";
    expect(() => databaseClientConfig(url)).toThrow(/DATABASE_CA_CERT/);
    try {
      databaseClientConfig(url);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      expect(message).not.toContain(url);
      expect(message).not.toContain("super-secret");
    }
  });
});

import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import {
  appendPostgresReceipt,
  compareAndSetRedisReceipt,
  listPersistedReceipts,
  loadPostgresReceiptSnapshot,
  loadReceipt,
  loadReceiptHead,
  loadRedisReceiptSnapshot,
  persistenceMode,
} from "./persist";

export type ReceiptKind = "scan" | "action" | "approval";

export type UnsignedReceipt = {
  kind: ReceiptKind;
  subjectId: string;
  decision: string;
  detail: Record<string, unknown>;
  sessionKey?: string;
};

export type AuditReceipt = UnsignedReceipt & {
  id: string;
  createdAt: string;
  prevHash: string;
  hash: string;
  signature: string;
};

export type ReceiptChainHead = {
  length: number;
  lastHash: string;
  signature: string;
};

export type ReceiptSigningMode = "configured" | "ephemeral-local";

const state = globalThis as unknown as {
  receiptChain?: AuditReceipt[];
  receiptIndex?: Map<string, AuditReceipt>;
  receiptHead?: ReceiptChainHead;
  ephemeralReceiptKey?: string;
};

function chain(): AuditReceipt[] {
  state.receiptChain ??= [];
  return state.receiptChain;
}

function index(): Map<string, AuditReceipt> {
  state.receiptIndex ??= new Map();
  return state.receiptIndex;
}

export function receiptSigningMode(): ReceiptSigningMode {
  if ((process.env.RECEIPT_SIGNING_KEY?.trim() ?? "") !== "") {
    return "configured";
  }
  if ((process.env.VERCEL?.trim() ?? "") !== "") {
    throw new Error("RECEIPT_SIGNING_KEY is required on Vercel");
  }
  return "ephemeral-local";
}

function signingKey(): string {
  const configured = process.env.RECEIPT_SIGNING_KEY?.trim() ?? "";
  if (configured !== "") {
    return configured;
  }
  if ((process.env.VERCEL?.trim() ?? "") !== "") {
    throw new Error("RECEIPT_SIGNING_KEY is required on Vercel");
  }
  state.ephemeralReceiptKey ??= randomBytes(32).toString("hex");
  return state.ephemeralReceiptKey;
}

function canonical(value: unknown): string {
  return JSON.stringify(sortValue(value));
}

function sortValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => sortValue(item));
  }
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return Object.keys(record)
      .sort()
      .reduce<Record<string, unknown>>((sorted, key) => {
        if (record[key] !== undefined) {
          sorted[key] = sortValue(record[key]);
        }
        return sorted;
      }, {});
  }
  return value;
}

function hashReceipt(receipt: Omit<AuditReceipt, "hash" | "signature">): string {
  return createHash("sha256").update(canonical(receipt)).digest("hex");
}

function sign(hash: string): string {
  return createHmac("sha256", signingKey()).update(hash).digest("hex");
}

function safeEqual(left: string, right: string): boolean {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
}

function signHead(length: number, lastHash: string): string {
  return sign(`head:${length}:${lastHash}`);
}

export function currentReceiptHead(): ReceiptChainHead {
  const receipts = chain();
  const length = receipts.length;
  const lastHash = receipts.at(-1)?.hash ?? "genesis";
  const head = { length, lastHash, signature: signHead(length, lastHash) };
  state.receiptHead = head;
  return head;
}

export function resetReceiptChain(): void {
  state.receiptChain = [];
  state.receiptIndex = new Map();
  state.receiptHead = undefined;
}

export function appendReceipt(input: UnsignedReceipt): AuditReceipt {
  const prevHash = chain().at(-1)?.hash ?? "genesis";
  const draft = {
    id: randomUUID(),
    createdAt: new Date().toISOString(),
    prevHash,
    kind: input.kind,
    subjectId: input.subjectId,
    decision: input.decision,
    detail: input.detail,
    sessionKey: input.sessionKey,
  };
  const hash = hashReceipt(draft);
  const receipt: AuditReceipt = { ...draft, hash, signature: sign(hash) };
  chain().push(receipt);
  index().set(receipt.id, receipt);
  currentReceiptHead();
  return receipt;
}

export function getReceipt(id: string): AuditReceipt | null {
  return index().get(id) ?? null;
}

export async function getStoredReceipt(id: string): Promise<AuditReceipt | null> {
  const local = getReceipt(id);
  if (local || persistenceMode() === "memory") {
    return local;
  }
  try {
    const stored = await loadReceipt(id);
    if (stored) {
      index().set(stored.id, stored);
      return stored;
    }
  } catch (error) {
    if ((process.env.VERCEL?.trim() ?? "") !== "") {
      throw error;
    }
  }
  return null;
}

export function missingRecordMessage(kind: "trace" | "receipt" | "approval"): string {
  if (persistenceMode() === "memory") {
    return `${kind} not found on this instance. A public demo needs Postgres or Redis so ${kind}s survive across serverless instances.`;
  }
  return `${kind} not found`;
}

export function listReceipts(): AuditReceipt[] {
  return [...chain()];
}

function buildReceipt(input: UnsignedReceipt, prevHash: string): AuditReceipt {
  const draft = {
    id: randomUUID(),
    createdAt: new Date().toISOString(),
    prevHash,
    kind: input.kind,
    subjectId: input.subjectId,
    decision: input.decision,
    detail: input.detail,
    sessionKey: input.sessionKey,
  };
  const hash = hashReceipt(draft);
  return { ...draft, hash, signature: sign(hash) };
}

function headFor(length: number, lastHash: string): ReceiptChainHead {
  return { length, lastHash, signature: signHead(length, lastHash) };
}

export async function recordReceipt(input: UnsignedReceipt): Promise<AuditReceipt> {
  const mode = persistenceMode();
  if (mode === "memory") {
    return appendReceipt(input);
  }
  if (mode === "postgres") {
    return appendPostgresReceipt((prevHash, length) => {
      const receipt = buildReceipt(input, prevHash);
      return { receipt, head: headFor(length + 1, receipt.hash) };
    });
  }
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const storedHead = await loadReceiptHead();
    const expected = storedHead ? JSON.stringify(storedHead) : "";
    const prevHash = storedHead?.lastHash ?? "genesis";
    const length = storedHead?.length ?? 0;
    const receipt = buildReceipt(input, prevHash);
    const nextHead = headFor(length + 1, receipt.hash);
    if (await compareAndSetRedisReceipt(expected, receipt, nextHead)) {
      return receipt;
    }
  }
  throw new Error("Receipt chain compare-and-set failed");
}

export async function loadStoredReceiptHead(): Promise<ReceiptChainHead | null> {
  if (persistenceMode() === "memory") {
    return state.receiptHead ?? currentReceiptHead();
  }
  return loadReceiptHead();
}

export async function listStoredReceipts(): Promise<AuditReceipt[]> {
  if (persistenceMode() === "memory") {
    return listReceipts();
  }
  return listPersistedReceipts(10_000);
}

export async function loadReceiptSnapshot(): Promise<{
  receipts: AuditReceipt[];
  head: ReceiptChainHead | null;
}> {
  const mode = persistenceMode();
  if (mode === "memory") {
    return { receipts: listReceipts(), head: state.receiptHead ?? currentReceiptHead() };
  }
  if (mode === "postgres") {
    return loadPostgresReceiptSnapshot();
  }
  return loadRedisReceiptSnapshot();
}

export function verifyReceipt(receipt: AuditReceipt): { ok: boolean; reason: string } {
  try {
    const { hash, signature, ...rest } = receipt;
    const expectedHash = hashReceipt(rest);
    if (!safeEqual(hash, expectedHash)) {
      return { ok: false, reason: "Receipt hash does not match its contents." };
    }
    if (!safeEqual(signature, sign(hash))) {
      return { ok: false, reason: "Receipt signature is invalid." };
    }
    return { ok: true, reason: "Receipt hash and signature are valid." };
  } catch (error) {
    const message = error instanceof Error ? error.message : "verification failed";
    return { ok: false, reason: `Fail-closed: ${message}` };
  }
}

export function emptyReceiptHead(): ReceiptChainHead {
  return { length: 0, lastHash: "genesis", signature: signHead(0, "genesis") };
}

export function verifyReceiptChain(
  receipts: AuditReceipt[],
  head: ReceiptChainHead | null,
): { ok: boolean; reason: string } {
  if (!head) {
    return { ok: false, reason: "Receipt chain head is missing." };
  }
  if (!safeEqual(head.signature, signHead(head.length, head.lastHash))) {
    return { ok: false, reason: "Receipt chain head signature is invalid." };
  }
  if (receipts.length === 0) {
    if (head.length === 0 && head.lastHash === "genesis") {
      return { ok: true, reason: "Receipt chain is empty." };
    }
    return { ok: false, reason: "Receipt chain is empty but the signed head is not." };
  }
  if (receipts.length !== head.length) {
    return { ok: false, reason: "Receipt chain length does not match the signed head." };
  }
  const byPrev = new Map<string, AuditReceipt[]>();
  for (const receipt of receipts) {
    const verified = verifyReceipt(receipt);
    if (!verified.ok) {
      return verified;
    }
    const siblings = byPrev.get(receipt.prevHash) ?? [];
    siblings.push(receipt);
    byPrev.set(receipt.prevHash, siblings);
  }
  let prev = "genesis";
  for (let index = 0; index < receipts.length; index += 1) {
    const next = byPrev.get(prev) ?? [];
    if (next.length !== 1 || !next[0]) {
      return { ok: false, reason: "Receipt chain is broken." };
    }
    prev = next[0].hash;
  }
  if (prev !== head.lastHash) {
    return { ok: false, reason: "Receipt chain tail does not match the signed head." };
  }
  return { ok: true, reason: "Receipt chain is intact." };
}

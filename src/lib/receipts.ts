import { createHash, createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { listPersistedReceipts, loadReceipt, persistReceipt, persistenceMode } from "./persist";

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

const state = globalThis as unknown as {
  receiptChain?: AuditReceipt[];
  receiptIndex?: Map<string, AuditReceipt>;
};

function chain(): AuditReceipt[] {
  state.receiptChain ??= [];
  return state.receiptChain;
}

function index(): Map<string, AuditReceipt> {
  state.receiptIndex ??= new Map();
  return state.receiptIndex;
}

function signingKey(): string {
  const configured = process.env.RECEIPT_SIGNING_KEY?.trim() ?? "";
  if (configured !== "") {
    return configured;
  }
  if ((process.env.VERCEL?.trim() ?? "") !== "") {
    throw new Error("RECEIPT_SIGNING_KEY is required on Vercel");
  }
  return "local-dev-receipt-key";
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

export function resetReceiptChain(): void {
  state.receiptChain = [];
  state.receiptIndex = new Map();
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

export async function recordReceipt(input: UnsignedReceipt): Promise<AuditReceipt> {
  const receipt = appendReceipt(input);
  if (persistenceMode() !== "memory") {
    try {
      await persistReceipt(receipt);
    } catch (error) {
      if ((process.env.VERCEL?.trim() ?? "") !== "") {
        throw error;
      }
    }
  }
  return receipt;
}

export async function listStoredReceipts(): Promise<AuditReceipt[]> {
  const local = listReceipts();
  if (persistenceMode() === "memory") {
    return local;
  }
  try {
    const stored = await listPersistedReceipts();
    const merged = new Map<string, AuditReceipt>();
    for (const receipt of [...stored, ...local]) {
      merged.set(receipt.id, receipt);
    }
    return [...merged.values()].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  } catch (error) {
    if ((process.env.VERCEL?.trim() ?? "") !== "") {
      throw error;
    }
    return local;
  }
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

export function verifyReceiptChain(receipts: AuditReceipt[]): { ok: boolean; reason: string } {
  let prev = "genesis";
  for (const receipt of receipts) {
    const verified = verifyReceipt(receipt);
    if (!verified.ok) {
      return verified;
    }
    if (receipt.prevHash !== prev) {
      return { ok: false, reason: "Receipt chain is broken." };
    }
    prev = receipt.hash;
  }
  return { ok: true, reason: "Receipt chain is intact." };
}

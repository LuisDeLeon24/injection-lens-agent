import { sql, withRepeatableRead, withTransaction } from "./db";
import { MAX_MEMORY_ENTRIES } from "./limits";
import type { Approval, ApprovalBinding, GrantedBy } from "./action-guard/approvals";
import type { MemoryEntry } from "./memory/types";
import type { AuditReceipt, ReceiptChainHead } from "./receipts";
import type { StoredDocumentScan } from "./documents/store";
import type { Incident } from "./incidents";
import type { ScanTrace } from "./types";

type PersistedRagScan = {
  id: string;
  sessionKey: string;
  query: string;
  createdAt: string;
  result: unknown;
};

type RedisConfig = { url: string; token: string };

function redisConfig(): RedisConfig | null {
  const url = (process.env.UPSTASH_REDIS_REST_URL ?? process.env.KV_REST_API_URL ?? "").trim();
  const token = (process.env.UPSTASH_REDIS_REST_TOKEN ?? process.env.KV_REST_API_TOKEN ?? "").trim();
  if (url === "" || token === "") {
    return null;
  }
  return { url: url.replace(/\/$/, ""), token };
}

export function persistenceMode(): "postgres" | "redis" | "memory" {
  if ((process.env.DATABASE_URL?.trim() ?? "") !== "") {
    return "postgres";
  }
  if (redisConfig()) {
    return "redis";
  }
  return "memory";
}

export async function probeStore(): Promise<"memory" | "ok" | "unavailable"> {
  const mode = persistenceMode();
  if (mode === "memory") {
    return "memory";
  }
  try {
    if (mode === "postgres") {
      await sql("select 1");
      return "ok";
    }
    const pong = await redisCommand(["PING"]);
    return pong === "PONG" || pong === "pong" ? "ok" : "unavailable";
  } catch (error) {
    console.error("store probe failed", error);
    return "unavailable";
  }
}

async function redisCommand(command: unknown[]): Promise<unknown> {
  const config = redisConfig();
  if (!config) {
    throw new Error("Redis is not configured");
  }
  const response = await fetch(config.url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${config.token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(command),
  });
  if (!response.ok) {
    throw new Error(`Redis HTTP ${response.status}`);
  }
  const payload = (await response.json()) as { result?: unknown };
  return payload.result;
}

export async function persistTrace(trace: ScanTrace): Promise<void> {
  const mode = persistenceMode();
  if (mode === "postgres") {
    await sql(
      `insert into traces (id, created_at, decision, risk_score, payload)
       values ($1, $2, $3, $4, $5::jsonb)
       on conflict (id) do update set payload = excluded.payload, decision = excluded.decision, risk_score = excluded.risk_score`,
      [trace.id, trace.createdAt, trace.decision, trace.riskScore, JSON.stringify(trace)],
    );
    return;
  }
  if (mode === "redis") {
    await redisCommand(["SET", `trace:${trace.id}`, JSON.stringify(trace), "EX", 60 * 60 * 24 * 7]);
    await redisCommand(["LPUSH", "trace-index", trace.id]);
    await redisCommand(["LTRIM", "trace-index", 0, 499]);
  }
}

export async function persistReceipt(receipt: AuditReceipt): Promise<void> {
  const mode = persistenceMode();
  if (mode === "postgres") {
    await sql(
      `insert into receipts (id, created_at, kind, decision, payload)
       values ($1, $2, $3, $4, $5::jsonb)
       on conflict (id) do update set payload = excluded.payload, decision = excluded.decision`,
      [receipt.id, receipt.createdAt, receipt.kind, receipt.decision, JSON.stringify(receipt)],
    );
    return;
  }
  if (mode === "redis") {
    await redisCommand(["SET", `receipt:${receipt.id}`, JSON.stringify(receipt), "EX", 60 * 60 * 24 * 7]);
    await redisCommand(["LPUSH", "receipt-index", receipt.id]);
  }
}

export async function listPersistedTraces(limit = 500): Promise<ScanTrace[]> {
  const mode = persistenceMode();
  if (mode === "postgres") {
    const rows = await sql<{ payload: ScanTrace | string }>(
      "select payload from traces order by created_at desc limit $1",
      [limit],
    );
    return rows.map((row) => (typeof row.payload === "string" ? (JSON.parse(row.payload) as ScanTrace) : row.payload));
  }
  if (mode === "redis") {
    const ids = await redisCommand(["LRANGE", "trace-index", 0, limit - 1]);
    if (!Array.isArray(ids)) {
      return [];
    }
    const traces: ScanTrace[] = [];
    for (const id of ids) {
      if (typeof id !== "string") {
        continue;
      }
      const payload = await redisCommand(["GET", `trace:${id}`]);
      if (typeof payload === "string" && payload !== "") {
        traces.push(JSON.parse(payload) as ScanTrace);
      }
    }
    return traces;
  }
  return [];
}

export async function loadReceipt(id: string): Promise<AuditReceipt | null> {
  const mode = persistenceMode();
  if (mode === "postgres") {
    const rows = await sql<{ payload: AuditReceipt | string }>(
      "select payload from receipts where id = $1 limit 1",
      [id],
    );
    const payload = rows[0]?.payload;
    if (!payload) {
      return null;
    }
    return typeof payload === "string" ? (JSON.parse(payload) as AuditReceipt) : payload;
  }
  if (mode === "redis") {
    const payload = await redisCommand(["GET", `receipt:${id}`]);
    if (typeof payload !== "string" || payload === "") {
      return null;
    }
    return JSON.parse(payload) as AuditReceipt;
  }
  return null;
}

export type StoredApproval = Approval;

export async function persistApproval(approval: StoredApproval): Promise<void> {
  const mode = persistenceMode();
  const ttlSec = Math.max(1, Math.ceil((Date.parse(approval.expiresAt) - Date.now()) / 1000));
  if (mode === "postgres") {
    await sql(
      `insert into action_approvals (id, tool, used, created_at, session_key, args_hash, content_hash, trace_id, expires_at, payload, granted, granted_by)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb, $11, $12)
       on conflict (id) do update set used = excluded.used, granted = excluded.granted, granted_by = excluded.granted_by, payload = excluded.payload`,
      [
        approval.id,
        approval.tool,
        approval.used,
        approval.createdAt,
        approval.sessionKey,
        approval.argsHash,
        approval.contentHash,
        approval.traceId,
        approval.expiresAt,
        JSON.stringify(approval),
        approval.granted,
        approval.grantedBy ?? null,
      ],
    );
    return;
  }
  if (mode === "redis") {
    await redisCommand(["SET", `approval:${approval.id}`, JSON.stringify(approval), "EX", ttlSec]);
  }
}

export async function loadApproval(id: string): Promise<StoredApproval | null> {
  const mode = persistenceMode();
  if (mode === "postgres") {
    const rows = await sql<{ payload: StoredApproval | string | null }>(
      "select payload from action_approvals where id = $1 limit 1",
      [id],
    );
    const payload = rows[0]?.payload;
    if (!payload) {
      return null;
    }
    return typeof payload === "string" ? (JSON.parse(payload) as StoredApproval) : payload;
  }
  if (mode === "redis") {
    const payload = await redisCommand(["GET", `approval:${id}`]);
    if (typeof payload !== "string" || payload === "") {
      return null;
    }
    return JSON.parse(payload) as StoredApproval;
  }
  return null;
}

export async function grantPersistedApproval(
  id: string,
  grantedBy: GrantedBy,
  sessionKey: string | null,
  now = Date.now(),
): Promise<Approval | null> {
  const mode = persistenceMode();
  if (mode === "postgres") {
    const rows = await sql<{ payload: Approval | string }>(
      `update action_approvals
       set granted = true,
           granted_by = $2,
           payload = jsonb_set(
             jsonb_set(coalesce(payload, '{}'::jsonb), '{granted}', 'true'::jsonb),
             '{grantedBy}',
             to_jsonb($2::text)
           )
       where id = $1
         and used = false
         and granted = false
         and expires_at > $3
         and ($4::text is null or session_key = $4)
       returning payload`,
      [id, grantedBy, new Date(now).toISOString(), grantedBy === "demo-session" ? sessionKey : null],
    );
    const payload = rows[0]?.payload;
    if (!payload) {
      return null;
    }
    return typeof payload === "string" ? (JSON.parse(payload) as Approval) : payload;
  }
  if (mode === "redis") {
    const script = `
      local raw = redis.call('GET', KEYS[1])
      if not raw then return nil end
      local approval = cjson.decode(raw)
      if approval.used or approval.granted then return nil end
      if approval.expiresAt <= ARGV[1] then return nil end
      if ARGV[2] == 'demo-session' and approval.sessionKey ~= ARGV[3] then return nil end
      approval.granted = true
      approval.grantedBy = ARGV[2]
      local ttl = redis.call('TTL', KEYS[1])
      if ttl < 1 then ttl = 1 end
      local encoded = cjson.encode(approval)
      redis.call('SET', KEYS[1], encoded, 'EX', ttl)
      return encoded
    `;
    const result = await redisCommand([
      "EVAL",
      script,
      1,
      `approval:${id}`,
      new Date(now).toISOString(),
      grantedBy,
      sessionKey ?? "",
    ]);
    if (typeof result !== "string" || result === "") {
      return null;
    }
    return JSON.parse(result) as Approval;
  }
  return null;
}

export async function consumePersistedApproval(id: string, binding: ApprovalBinding, now = Date.now()): Promise<boolean> {
  const mode = persistenceMode();
  if (mode === "postgres") {
    const rows = await sql<{ id: string }>(
      `update action_approvals
       set used = true,
           payload = jsonb_set(coalesce(payload, '{}'::jsonb), '{used}', 'true'::jsonb)
       where id = $1
         and used = false
         and granted = true
         and session_key = $2
         and tool = $3
         and args_hash = $4
         and content_hash = $5
         and (trace_id = '' or trace_id = $6)
         and expires_at > $7
       returning id`,
      [
        id,
        binding.sessionKey,
        binding.tool,
        binding.argsHash,
        binding.contentHash,
        binding.traceId,
        new Date(now).toISOString(),
      ],
    );
    return rows.length === 1;
  }
  if (mode === "redis") {
    const script = `
      local raw = redis.call('GET', KEYS[1])
      if not raw then return 0 end
      local approval = cjson.decode(raw)
      if approval.used or not approval.granted then return 0 end
      if approval.sessionKey ~= ARGV[1] then return 0 end
      if approval.tool ~= ARGV[2] then return 0 end
      if approval.argsHash ~= ARGV[3] then return 0 end
      if approval.contentHash ~= ARGV[4] then return 0 end
      if approval.traceId ~= '' and approval.traceId ~= ARGV[5] then return 0 end
      if approval.expiresAt <= ARGV[6] then return 0 end
      approval.used = true
      local ttl = redis.call('TTL', KEYS[1])
      if ttl < 1 then ttl = 1 end
      redis.call('SET', KEYS[1], cjson.encode(approval), 'EX', ttl)
      return 1
    `;
    const result = await redisCommand([
      "EVAL",
      script,
      1,
      `approval:${id}`,
      binding.sessionKey,
      binding.tool,
      binding.argsHash,
      binding.contentHash,
      binding.traceId,
      new Date(now).toISOString(),
    ]);
    return result === 1 || result === "1";
  }
  return false;
}

export async function persistReceiptHead(head: ReceiptChainHead): Promise<void> {
  const mode = persistenceMode();
  if (mode === "postgres") {
    await sql(
      `insert into receipt_chain_head (id, length, last_hash, signature)
       values (1, $1, $2, $3)
       on conflict (id) do update set length = excluded.length, last_hash = excluded.last_hash, signature = excluded.signature`,
      [head.length, head.lastHash, head.signature],
    );
    return;
  }
  if (mode === "redis") {
    await redisCommand(["SET", "receipt-head", JSON.stringify(head)]);
  }
}

export async function loadReceiptHead(): Promise<ReceiptChainHead | null> {
  const mode = persistenceMode();
  if (mode === "postgres") {
    const rows = await sql<{ length: number; last_hash: string; signature: string }>(
      "select length, last_hash, signature from receipt_chain_head where id = 1 limit 1",
    );
    const row = rows[0];
    if (!row) {
      return null;
    }
    return { length: Number(row.length), lastHash: row.last_hash, signature: row.signature };
  }
  if (mode === "redis") {
    const payload = await redisCommand(["GET", "receipt-head"]);
    if (typeof payload !== "string" || payload === "") {
      return null;
    }
    return JSON.parse(payload) as ReceiptChainHead;
  }
  return null;
}

export async function appendPostgresReceipt(
  build: (prevHash: string, length: number) => { receipt: AuditReceipt; head: ReceiptChainHead },
): Promise<AuditReceipt> {
  return withTransaction(async (client) => {
    await client.query("select pg_advisory_xact_lock(7272742)");
    const headRows = await client.query<{ length: number; last_hash: string }>(
      "select length, last_hash from receipt_chain_head where id = 1 for update",
    );
    const countRows = await client.query<{ count: string }>("select count(*)::text as count from receipts");
    const count = Number(countRows.rows[0]?.count ?? "0");
    const head = headRows.rows[0];
    if (!head && count > 0) {
      throw new Error("Receipt chain head is missing.");
    }
    if (head && Number(head.length) !== count) {
      throw new Error("Receipt chain length does not match the signed head.");
    }
    const prevHash = head?.last_hash ?? "genesis";
    const length = head ? Number(head.length) : 0;
    const built = build(prevHash, length);
    await client.query(
      `insert into receipts (id, created_at, kind, decision, payload)
       values ($1, $2, $3, $4, $5::jsonb)`,
      [built.receipt.id, built.receipt.createdAt, built.receipt.kind, built.receipt.decision, JSON.stringify(built.receipt)],
    );
    await client.query(
      `insert into receipt_chain_head (id, length, last_hash, signature)
       values (1, $1, $2, $3)
       on conflict (id) do update set length = excluded.length, last_hash = excluded.last_hash, signature = excluded.signature`,
      [built.head.length, built.head.lastHash, built.head.signature],
    );
    return built.receipt;
  });
}

export async function compareAndSetRedisReceipt(
  expectedHead: string,
  receipt: AuditReceipt,
  nextHead: ReceiptChainHead,
): Promise<boolean> {
  const script = `
    local current = redis.call('GET', KEYS[1])
    if current == false then current = '' end
    if current ~= ARGV[1] then return 0 end
    redis.call('SET', KEYS[2], ARGV[2])
    redis.call('LPUSH', 'receipt-index', ARGV[4])
    redis.call('SET', KEYS[1], ARGV[3])
    return 1
  `;
  const result = await redisCommand([
    "EVAL",
    script,
    2,
    "receipt-head",
    `receipt:${receipt.id}`,
    expectedHead,
    JSON.stringify(receipt),
    JSON.stringify(nextHead),
    receipt.id,
  ]);
  return result === 1;
}

function receiptFromPayload(payload: AuditReceipt | string): AuditReceipt {
  return typeof payload === "string" ? (JSON.parse(payload) as AuditReceipt) : payload;
}

export async function loadPostgresReceiptSnapshot(): Promise<{
  receipts: AuditReceipt[];
  head: ReceiptChainHead | null;
}> {
  return withRepeatableRead(async (client) => {
    const receiptRows = await client.query<{ payload: AuditReceipt | string }>(
      "select payload from receipts order by created_at asc",
    );
    const headRows = await client.query<{ length: number; last_hash: string; signature: string }>(
      "select length, last_hash, signature from receipt_chain_head where id = 1 limit 1",
    );
    const headRow = headRows.rows[0];
    return {
      receipts: receiptRows.rows.map((row) => receiptFromPayload(row.payload)),
      head: headRow
        ? { length: Number(headRow.length), lastHash: headRow.last_hash, signature: headRow.signature }
        : null,
    };
  });
}

export async function loadRedisReceiptSnapshot(): Promise<{
  receipts: AuditReceipt[];
  head: ReceiptChainHead | null;
}> {
  const script = `
    local head = redis.call('GET', 'receipt-head')
    local ids = redis.call('LRANGE', 'receipt-index', 0, -1)
    local out = { head or '' }
    for i = #ids, 1, -1 do
      out[#out + 1] = redis.call('GET', 'receipt:' .. ids[i]) or ''
    end
    return out
  `;
  const result = await redisCommand(["EVAL", script, 0]);
  if (!Array.isArray(result)) {
    return { receipts: [], head: null };
  }
  const [headPayload, ...receiptPayloads] = result;
  const receipts: AuditReceipt[] = [];
  for (const payload of receiptPayloads) {
    if (typeof payload === "string" && payload !== "") {
      receipts.push(JSON.parse(payload) as AuditReceipt);
    }
  }
  return {
    receipts,
    head: typeof headPayload === "string" && headPayload !== "" ? (JSON.parse(headPayload) as ReceiptChainHead) : null,
  };
}

export async function listPersistedReceipts(limit = 500): Promise<AuditReceipt[]> {
  const mode = persistenceMode();
  if (mode === "postgres") {
    const rows = await sql<{ payload: AuditReceipt | string }>(
      `select payload from receipts
       where id in (select id from receipts order by created_at desc limit $1)
       order by created_at asc`,
      [limit],
    );
    return rows.map((row) =>
      typeof row.payload === "string" ? (JSON.parse(row.payload) as AuditReceipt) : row.payload,
    );
  }
  if (mode === "redis") {
    const ids = await redisCommand(["LRANGE", "receipt-index", 0, limit - 1]);
    if (!Array.isArray(ids)) {
      return [];
    }
    const receipts: AuditReceipt[] = [];
    for (const id of ids) {
      if (typeof id !== "string") {
        continue;
      }
      const payload = await redisCommand(["GET", `receipt:${id}`]);
      if (typeof payload === "string" && payload !== "") {
        receipts.push(JSON.parse(payload) as AuditReceipt);
      }
    }
    return receipts.reverse();
  }
  return [];
}

export async function persistMemoryEntry(entry: MemoryEntry): Promise<void> {
  const mode = persistenceMode();
  const ttlSec = Math.max(1, Math.ceil((Date.parse(entry.expiresAt) - Date.now()) / 1000));
  if (mode === "postgres") {
    await sql(
      `insert into attack_memory (scope, signature, expires_at, payload)
       values ($1, $2, $3, $4::jsonb)
       on conflict (scope, signature) do update set expires_at = excluded.expires_at, payload = excluded.payload`,
      [entry.scope, entry.signature, entry.expiresAt, JSON.stringify(entry)],
    );
    await sql(
      `delete from attack_memory
       where scope = $1
         and signature in (
           select signature from (
             select signature
             from attack_memory
             where scope = $1
             order by expires_at desc
             offset $2
           ) stale
         )`,
      [entry.scope, MAX_MEMORY_ENTRIES],
    );
    return;
  }
  if (mode === "redis") {
    await redisCommand(["SET", `memory:${entry.scope}:${entry.signature}`, JSON.stringify(entry), "EX", ttlSec]);
    await redisCommand(["LPUSH", `memory-index:${entry.scope}`, entry.signature]);
    const overflow = await redisCommand(["LRANGE", `memory-index:${entry.scope}`, MAX_MEMORY_ENTRIES, -1]);
    await redisCommand(["LTRIM", `memory-index:${entry.scope}`, 0, MAX_MEMORY_ENTRIES - 1]);
    await redisCommand(["EXPIRE", `memory-index:${entry.scope}`, ttlSec]);
    if (Array.isArray(overflow)) {
      for (const item of overflow) {
        if (typeof item === "string" && item !== entry.signature) {
          await redisCommand(["DEL", `memory:${entry.scope}:${item}`]);
        }
      }
    }
  }
}

export async function loadMemoryEntry(scope: string, signature: string): Promise<MemoryEntry | null> {
  const mode = persistenceMode();
  if (mode === "postgres") {
    const rows = await sql<{ payload: MemoryEntry | string }>(
      "select payload from attack_memory where scope = $1 and signature = $2 and expires_at > now() limit 1",
      [scope, signature],
    );
    const payload = rows[0]?.payload;
    if (!payload) {
      return null;
    }
    return typeof payload === "string" ? (JSON.parse(payload) as MemoryEntry) : payload;
  }
  if (mode === "redis") {
    const payload = await redisCommand(["GET", `memory:${scope}:${signature}`]);
    if (typeof payload !== "string" || payload === "") {
      return null;
    }
    return JSON.parse(payload) as MemoryEntry;
  }
  return null;
}

export async function persistRagScan(record: PersistedRagScan): Promise<void> {
  const mode = persistenceMode();
  if (mode === "postgres") {
    await sql(
      `insert into rag_scans (id, session_key, created_at, payload)
       values ($1, $2, $3, $4::jsonb)
       on conflict (id) do update set payload = excluded.payload`,
      [record.id, record.sessionKey, record.createdAt, JSON.stringify(record)],
    );
    return;
  }
  if (mode === "redis") {
    await redisCommand(["SET", `rag-scan:${record.id}`, JSON.stringify(record), "EX", 60 * 60 * 24 * 7]);
  }
}

export async function loadPersistedRagScan(id: string): Promise<PersistedRagScan | null> {
  const mode = persistenceMode();
  if (mode === "postgres") {
    const rows = await sql<{ payload: PersistedRagScan | string }>(
      "select payload from rag_scans where id = $1 limit 1",
      [id],
    );
    const payload = rows[0]?.payload;
    if (!payload) {
      return null;
    }
    return typeof payload === "string" ? (JSON.parse(payload) as PersistedRagScan) : payload;
  }
  if (mode === "redis") {
    const payload = await redisCommand(["GET", `rag-scan:${id}`]);
    if (typeof payload !== "string" || payload === "") {
      return null;
    }
    return JSON.parse(payload) as PersistedRagScan;
  }
  return null;
}

export async function persistRagSessionFlag(sessionKey: string): Promise<void> {
  const mode = persistenceMode();
  if (mode === "postgres") {
    await sql(
      `insert into rag_session_flags (session_key, flagged, updated_at)
       values ($1, true, now())
       on conflict (session_key) do update set flagged = true, updated_at = now()`,
      [sessionKey],
    );
    return;
  }
  if (mode === "redis") {
    await redisCommand(["SET", `rag-session:${sessionKey}`, "1", "EX", 60 * 60 * 24 * 7]);
  }
}

export async function loadRagSessionFlag(sessionKey: string): Promise<boolean> {
  const mode = persistenceMode();
  if (mode === "postgres") {
    const rows = await sql<{ flagged: boolean }>(
      "select flagged from rag_session_flags where session_key = $1 limit 1",
      [sessionKey],
    );
    return rows[0]?.flagged === true;
  }
  if (mode === "redis") {
    const payload = await redisCommand(["GET", `rag-session:${sessionKey}`]);
    return payload === "1";
  }
  return false;
}

export async function persistDocumentSessionFlag(sessionKey: string): Promise<void> {
  const mode = persistenceMode();
  if (mode === "postgres") {
    await sql(
      `insert into document_session_flags (session_key, flagged, updated_at)
       values ($1, true, now())
       on conflict (session_key) do update set flagged = true, updated_at = now()`,
      [sessionKey],
    );
    return;
  }
  if (mode === "redis") {
    await redisCommand(["SET", `document-session:${sessionKey}`, "1", "EX", 60 * 60 * 24 * 7]);
  }
}

export async function loadDocumentSessionFlag(sessionKey: string): Promise<boolean> {
  const mode = persistenceMode();
  if (mode === "postgres") {
    const rows = await sql<{ flagged: boolean }>(
      "select flagged from document_session_flags where session_key = $1 limit 1",
      [sessionKey],
    );
    return rows[0]?.flagged === true;
  }
  if (mode === "redis") {
    const payload = await redisCommand(["GET", `document-session:${sessionKey}`]);
    return payload === "1";
  }
  return false;
}

export async function persistDocumentScan(record: StoredDocumentScan): Promise<void> {
  const mode = persistenceMode();
  if (mode === "postgres") {
    await sql(
      `insert into document_scans (id, session_key, created_at, payload)
       values ($1, $2, $3, $4::jsonb)
       on conflict (id) do update set payload = excluded.payload`,
      [record.id, record.sessionKey, record.createdAt, JSON.stringify(record)],
    );
    return;
  }
  if (mode === "redis") {
    await redisCommand(["SET", `document-scan:${record.id}`, JSON.stringify(record), "EX", 60 * 60 * 24 * 7]);
  }
}

export async function loadPersistedDocumentScan(id: string): Promise<StoredDocumentScan | null> {
  const mode = persistenceMode();
  if (mode === "postgres") {
    const rows = await sql<{ payload: StoredDocumentScan | string }>(
      "select payload from document_scans where id = $1 limit 1",
      [id],
    );
    const payload = rows[0]?.payload;
    if (!payload) {
      return null;
    }
    return typeof payload === "string" ? (JSON.parse(payload) as StoredDocumentScan) : payload;
  }
  if (mode === "redis") {
    const payload = await redisCommand(["GET", `document-scan:${id}`]);
    if (typeof payload !== "string" || payload === "") {
      return null;
    }
    return JSON.parse(payload) as StoredDocumentScan;
  }
  return null;
}

export async function persistIncident(incident: Incident): Promise<void> {
  const mode = persistenceMode();
  if (mode === "postgres") {
    await sql(
      `insert into incidents (id, session_key, created_at, payload)
       values ($1, $2, $3, $4::jsonb)
       on conflict (id) do update set payload = excluded.payload`,
      [incident.id, incident.sessionKey, incident.createdAt, JSON.stringify(incident)],
    );
    return;
  }
  if (mode === "redis") {
    await redisCommand(["SET", `incident:${incident.id}`, JSON.stringify(incident), "EX", 60 * 60 * 24 * 7]);
  }
}

export async function loadIncident(id: string): Promise<Incident | null> {
  const mode = persistenceMode();
  if (mode === "postgres") {
    const rows = await sql<{ payload: Incident | string }>(
      "select payload from incidents where id = $1 limit 1",
      [id],
    );
    const payload = rows[0]?.payload;
    if (!payload) {
      return null;
    }
    return typeof payload === "string" ? (JSON.parse(payload) as Incident) : payload;
  }
  if (mode === "redis") {
    const payload = await redisCommand(["GET", `incident:${id}`]);
    if (typeof payload !== "string" || payload === "") {
      return null;
    }
    return JSON.parse(payload) as Incident;
  }
  return null;
}

export async function loadTrace(id: string): Promise<ScanTrace | null> {
  const mode = persistenceMode();
  if (mode === "postgres") {
    const rows = await sql<{ payload: ScanTrace | string }>(
      "select payload from traces where id = $1 limit 1",
      [id],
    );
    const payload = rows[0]?.payload;
    if (!payload) {
      return null;
    }
    return typeof payload === "string" ? (JSON.parse(payload) as ScanTrace) : payload;
  }
  if (mode === "redis") {
    const payload = await redisCommand(["GET", `trace:${id}`]);
    if (typeof payload !== "string" || payload === "") {
      return null;
    }
    return JSON.parse(payload) as ScanTrace;
  }
  return null;
}

import { sql } from "./db";
import { MAX_STORED_TRACES } from "./limits";
import type { ScanTrace } from "./types";

const memory = globalThis as unknown as { traceMemory?: Map<string, ScanTrace> };

function memoryStore(): Map<string, ScanTrace> {
  memory.traceMemory ??= new Map();
  return memory.traceMemory;
}

export async function saveTrace(trace: ScanTrace): Promise<void> {
  memoryStore().set(trace.id, trace);
  if (memoryStore().size > MAX_STORED_TRACES) {
    const oldest = memoryStore().keys().next().value;
    if (oldest) {
      memoryStore().delete(oldest);
    }
  }
  try {
    await sql(
      `insert into traces (id, created_at, decision, risk_score, payload)
       values ($1, $2, $3, $4, $5::jsonb)
       on conflict (id) do update set payload = excluded.payload, decision = excluded.decision, risk_score = excluded.risk_score`,
      [trace.id, trace.createdAt, trace.decision, trace.riskScore, JSON.stringify(trace)],
    );
  } catch (error) {
    const published = (process.env.CURSOR_APP_ID?.trim() ?? "") !== "";
    if (published) {
      throw error;
    }
    // Local runs keep the in-memory copy if the database is unavailable.
  }
}

export async function getTrace(id: string): Promise<ScanTrace | null> {
  const cached = memoryStore().get(id);
  if (cached) {
    return cached;
  }
  try {
    const rows = await sql<{ payload: ScanTrace | string }>(
      "select payload from traces where id = $1 limit 1",
      [id],
    );
    const payload = rows[0]?.payload;
    if (!payload) {
      return null;
    }
    const trace = typeof payload === "string" ? (JSON.parse(payload) as ScanTrace) : payload;
    memoryStore().set(id, trace);
    return trace;
  } catch (error) {
    const published = (process.env.CURSOR_APP_ID?.trim() ?? "") !== "";
    if (published) {
      throw error;
    }
    return null;
  }
}

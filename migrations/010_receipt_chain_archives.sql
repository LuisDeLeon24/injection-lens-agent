create table if not exists receipt_chain_archives (
  id text primary key,
  archived_at timestamptz not null default now(),
  reason text not null,
  previous_head jsonb,
  receipt_count integer not null,
  receipts jsonb not null
);

create table if not exists receipts (
  id text primary key,
  created_at timestamptz not null default now(),
  kind text not null,
  decision text not null,
  payload jsonb not null
);

create index if not exists receipts_created_at_idx on receipts (created_at desc);

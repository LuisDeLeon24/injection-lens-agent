create table if not exists document_scans (
  id text primary key,
  session_key text not null,
  created_at timestamptz not null default now(),
  payload jsonb not null
);

create index if not exists document_scans_session_key_idx on document_scans (session_key);

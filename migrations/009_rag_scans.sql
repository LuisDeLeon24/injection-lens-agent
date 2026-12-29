create table if not exists rag_scans (
  id text primary key,
  session_key text not null,
  created_at timestamptz not null default now(),
  payload jsonb not null
);

create index if not exists rag_scans_session_key_idx on rag_scans (session_key);

create table if not exists rag_session_flags (
  session_key text primary key,
  flagged boolean not null,
  updated_at timestamptz not null default now()
);

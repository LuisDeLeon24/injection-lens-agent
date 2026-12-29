create table if not exists document_session_flags (
  session_key text primary key,
  flagged boolean not null,
  updated_at timestamptz not null default now()
);

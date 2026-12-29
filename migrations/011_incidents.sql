create table if not exists incidents (
  id text primary key,
  session_key text not null,
  created_at timestamptz not null default now(),
  payload jsonb not null
);

create index if not exists incidents_session_key_idx on incidents (session_key);

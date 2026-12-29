create table if not exists traces (
  id text primary key,
  created_at timestamptz not null default now(),
  decision text not null,
  risk_score integer not null,
  payload jsonb not null
);

create index if not exists traces_created_at_idx on traces (created_at desc);

create table if not exists attack_memory (
  scope text not null,
  signature text not null,
  expires_at timestamptz not null,
  payload jsonb not null,
  primary key (scope, signature)
);

create index if not exists attack_memory_expires_at_idx on attack_memory (expires_at);

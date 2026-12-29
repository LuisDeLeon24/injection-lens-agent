create table if not exists action_approvals (
  id text primary key,
  tool text not null,
  used boolean not null default false,
  created_at timestamptz not null default now()
);

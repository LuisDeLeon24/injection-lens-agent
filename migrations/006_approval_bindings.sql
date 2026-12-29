alter table action_approvals add column if not exists session_key text not null default '';
alter table action_approvals add column if not exists args_hash text not null default '';
alter table action_approvals add column if not exists content_hash text not null default '';
alter table action_approvals add column if not exists trace_id text not null default '';
alter table action_approvals add column if not exists expires_at timestamptz not null default now();
alter table action_approvals add column if not exists payload jsonb;

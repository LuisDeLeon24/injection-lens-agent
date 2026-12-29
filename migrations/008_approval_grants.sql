alter table action_approvals add column if not exists granted boolean not null default false;
alter table action_approvals add column if not exists granted_by text;

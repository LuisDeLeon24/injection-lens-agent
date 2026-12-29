create table if not exists llm_spend (
  id integer primary key,
  spent_usd double precision not null default 0,
  calls integer not null default 0,
  updated_at timestamptz not null default now()
);

insert into llm_spend (id, spent_usd, calls)
values (1, 0, 0)
on conflict (id) do nothing;

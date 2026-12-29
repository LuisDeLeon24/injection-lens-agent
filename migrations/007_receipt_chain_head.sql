create table if not exists receipt_chain_head (
  id integer primary key,
  length integer not null,
  last_hash text not null,
  signature text not null
);

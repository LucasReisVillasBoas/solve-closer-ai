-- Migração já registrada no projeto Supabase. Importada para reconciliar o histórico de deploy.
create schema if not exists "v2-test";

create table if not exists "v2-test".hubspot_thread_snapshots (
  source text not null,
  id uuid not null,
  captured_at bigint not null,
  threads jsonb not null check (jsonb_typeof(threads) = 'array'),
  primary key (source, id)
);

create index if not exists hubspot_thread_snapshots_source_time_idx
  on "v2-test".hubspot_thread_snapshots (source, captured_at desc);

alter table "v2-test".hubspot_thread_snapshots enable row level security;
revoke all on "v2-test".hubspot_thread_snapshots from public, anon, authenticated;

;

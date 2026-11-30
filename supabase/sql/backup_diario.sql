-- Aplicado em 30/11/2026 (migração recordes_backup_diario).
-- Cópia diária de public.docs às 03h (Brasília), fora do schema exposto pela API.
-- Guarda 35 dias e, para sempre, a cópia do dia 1 de cada mês.
-- Restaurar um documento: insert into public.docs select athlete_id, col, id, data, updated_at
--   from backup.docs_daily where day = '<data>' and athlete_id = <id> and col = '<col>' and id = '<id>'
--   on conflict (athlete_id, col, id) do update set data = excluded.data, updated_at = excluded.updated_at;
create schema if not exists backup;
revoke all on schema backup from public, anon, authenticated;

create table if not exists backup.docs_daily (
  day date not null,
  athlete_id bigint not null,
  col text not null,
  id text not null,
  data jsonb,
  updated_at timestamptz,
  primary key (day, athlete_id, col, id)
);
revoke all on backup.docs_daily from public, anon, authenticated;

create or replace function backup.snapshot_docs() returns integer
language plpgsql security definer set search_path = '' as $$
declare d date := (now() at time zone 'America/Sao_Paulo')::date; n integer;
begin
  delete from backup.docs_daily where day = d;
  insert into backup.docs_daily (day, athlete_id, col, id, data, updated_at)
    select d, athlete_id, col, id, data, updated_at from public.docs;
  get diagnostics n = row_count;
  delete from backup.docs_daily where day < d - 35 and extract(day from day) <> 1;
  return n;
end $$;
revoke all on function backup.snapshot_docs() from public, anon, authenticated;

select cron.schedule('rc-backup', '0 6 * * *', 'select backup.snapshot_docs()');

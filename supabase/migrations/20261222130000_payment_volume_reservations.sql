-- CR6 follow-up: durable holds on the shared monthly payment-volume allowance. Checkout and vendor
-- payout admission read the month's payments and active holds and insert/replace a hold in one
-- serializable transaction, so two admissions cannot both spend the last headroom. Server-only:
-- browser grants are read-only with no permissive policy, and the server routes are the only writers.
-- Safe to run twice.

create table if not exists public."paymentVolumeReservations" (
  id text primary key check (char_length(id) between 1 and 200 and id !~ '[[:space:][:cntrl:]]'),
  data jsonb not null default '{}'::jsonb,
  workspace_id text generated always as (data->>'workspaceId') stored,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists "paymentVolumeReservations_ws_month_idx"
  on public."paymentVolumeReservations" (workspace_id, (data->>'month'));

insert into public.lf_rules (table_name, allowed_keys) values ('paymentVolumeReservations', '{}')
  on conflict (table_name) do update set allowed_keys = '{}';

do $$
begin
  execute 'alter table public."paymentVolumeReservations" enable row level security';
  execute 'revoke all on public."paymentVolumeReservations" from public, anon, authenticated';
  execute 'grant select on public."paymentVolumeReservations" to authenticated';
  execute 'drop trigger if exists lf_guard on public."paymentVolumeReservations"';
  execute 'create trigger lf_guard before insert or update or delete on public."paymentVolumeReservations" for each row execute function public.lf_guard()';
  execute 'drop policy if exists two_step_login on public."paymentVolumeReservations"';
  execute 'create policy two_step_login on public."paymentVolumeReservations" as restrictive for all to authenticated using ((select private.lf_mfa_ok())) with check ((select private.lf_mfa_ok()))';
end $$;

-- Flo's sandbox gets draft-only overlay storage; no live book read.
do $$
begin
  if to_regclass('sandbox."paymentVolumeReservations"') is null then
    execute format('call sandbox.install_overlay(%L)', 'paymentVolumeReservations');
  end if;
end $$;

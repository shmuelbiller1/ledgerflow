-- #1319 seller metering snapshots (durable runs) for Path A seller billing.
--
-- One row per seller workspace and billing period (YYYY-MM), created by `seller.meteringrun` or
-- the daily sellerMetering job. The row snapshots metered inputs, the caller-supplied rate plan,
-- lines and an unsaved invoice draft; it is not an invoice and never records a charge.
--
-- Server-only, like platformGrants: no browser write keys, no browser read policy (a SELECT grant
-- with no permissive policy shows zero rows), guard trigger + lf_rules row, and the two-step login
-- restrictive policy. Safe to run twice.

create table if not exists public."sellerBillingRuns" (
  id text primary key
    check (char_length(id) between 1 and 200 and id !~ '[[:space:][:cntrl:]]'),
  data jsonb not null default '{}'::jsonb,
  workspace_id text generated always as (data->>'workspaceId') stored,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists "sellerBillingRuns_seller_idx" on public."sellerBillingRuns" ((data->>'sellerWorkspaceId'));
create index if not exists "sellerBillingRuns_period_idx" on public."sellerBillingRuns" ((data->>'period'));
-- Backstop for the service's deterministic run id: at most one snapshot per seller and period.
create unique index if not exists "sellerBillingRuns_seller_period_uidx"
  on public."sellerBillingRuns" ((data->>'sellerWorkspaceId'), (data->>'period'));

alter table public."sellerBillingRuns" enable row level security;

insert into public.lf_rules (table_name, allowed_keys) values ('sellerBillingRuns', '{}')
  on conflict (table_name) do update set allowed_keys = '{}';

drop trigger if exists lf_guard on public."sellerBillingRuns";
create trigger lf_guard before insert or update or delete on public."sellerBillingRuns"
  for each row execute function public.lf_guard();

revoke all on public."sellerBillingRuns" from public, anon, authenticated;
grant select on public."sellerBillingRuns" to authenticated;

drop policy if exists two_step_login on public."sellerBillingRuns";
create policy two_step_login on public."sellerBillingRuns" as restrictive for all to authenticated
  using ((select private.lf_mfa_ok())) with check ((select private.lf_mfa_ok()));

do $$
begin
  if to_regclass('sandbox."sellerBillingRuns"') is null then
    call sandbox.install_overlay('sellerBillingRuns');
  end if;
end $$;

-- CRM leads and deals (AI #3, 28 Dec 2026): two new workspace-scoped collections, written only by the server
-- commands in src/areas/crm/commands, read by workspace members. A lead is not a customer and a deal is not
-- money: nothing here posts to the ledger. Safe to run twice.

create table if not exists public.leads (
  id text primary key
    check (char_length(id) between 1 and 200 and id !~ '[[:space:][:cntrl:]]'),
  data jsonb not null default '{}'::jsonb,
  workspace_id text generated always as (data->>'workspaceId') stored,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists "leads_ws_idx" on public.leads (workspace_id);
create index if not exists "leads_owner_idx" on public.leads (workspace_id, (data->>'ownerUid'));

create table if not exists public.deals (
  id text primary key
    check (char_length(id) between 1 and 200 and id !~ '[[:space:][:cntrl:]]'),
  data jsonb not null default '{}'::jsonb,
  workspace_id text generated always as (data->>'workspaceId') stored,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists "deals_ws_idx" on public.deals (workspace_id);
create index if not exists "deals_stage_idx" on public.deals (workspace_id, (data->>'stage'));
create index if not exists "deals_close_idx" on public.deals (workspace_id, (data->>'expectedCloseDate'));
create index if not exists "deals_customer_idx" on public.deals (workspace_id, (data->>'customerId'));
create index if not exists "deals_lead_idx" on public.deals (workspace_id, (data->>'leadId'));

alter table public.leads enable row level security;
alter table public.deals enable row level security;

insert into public.lf_rules (table_name, allowed_keys, immutable_keys) values
  ('leads',
   '{id,uid,workspaceId,name,companyName,email,phone,taxNumber,source,ownerUid,notes,metadata,convertedCustomerId,createdBy,createdAt,updatedAt}',
   '{id,workspaceId,convertedCustomerId,createdBy,createdAt}'),
  ('deals',
   '{id,uid,workspaceId,title,leadId,customerId,expectedAmountCents,currency,expectedCloseDate,stage,ownerUid,lostReason,labels,estimateIds,invoiceIds,closedAt,closedBy,metadata,createdBy,createdAt,updatedAt}',
   '{id,workspaceId,estimateIds,invoiceIds,closedAt,closedBy,createdBy,createdAt}')
on conflict (table_name) do update
  set allowed_keys = excluded.allowed_keys, immutable_keys = excluded.immutable_keys;

do $$
begin
  drop trigger if exists lf_guard on public.leads;
  create trigger lf_guard before insert or update or delete on public.leads
    for each row execute function public.lf_guard();
  drop trigger if exists lf_guard on public.deals;
  create trigger lf_guard before insert or update or delete on public.deals
    for each row execute function public.lf_guard();

  -- members read, every write goes through the server commands (no write policy, no write grant)
  drop policy if exists member_read on public.leads;
  create policy member_read on public.leads for select to authenticated
    using (public.lf_is_member(workspace_id));
  drop policy if exists member_read on public.deals;
  create policy member_read on public.deals for select to authenticated
    using (public.lf_is_member(workspace_id));

  drop policy if exists two_step_login on public.leads;
  create policy two_step_login on public.leads as restrictive for all to authenticated
    using ((select private.lf_mfa_ok())) with check ((select private.lf_mfa_ok()));
  drop policy if exists two_step_login on public.deals;
  create policy two_step_login on public.deals as restrictive for all to authenticated
    using ((select private.lf_mfa_ok())) with check ((select private.lf_mfa_ok()));

  grant select on public.leads to authenticated;
  grant select on public.deals to authenticated;
  revoke all on public.leads from anon;
  revoke all on public.deals from anon;
end $$;

do $$
begin
  if to_regclass('sandbox.leads') is null then
    call sandbox.install_overlay('leads');
  else
    call sandbox.configure_overlay_reads('leads');
  end if;
  if to_regclass('sandbox.deals') is null then
    call sandbox.install_overlay('deals');
  else
    call sandbox.configure_overlay_reads('deals');
  end if;
end $$;

-- the workspace's own open stage list for deals (server command crm.stages), never a user write
update public.lf_rules
set allowed_keys = coalesce(allowed_keys, '{}') || array['crmStages'],
    immutable_keys = coalesce(immutable_keys, '{}') || array['crmStages']
where table_name = 'workspaces' and not ('crmStages' = any(coalesce(allowed_keys, '{}')));

comment on table public.leads is 'CRM leads: a person or company before it is a customer. Server-written, member-read, not money.';
comment on table public.deals is 'CRM deals: expected money only, never posted to the ledger. Server-written, member-read.';

-- PR-020 / OPEN-333: keep estimate-signing bearer credentials out of member-readable estimates.
-- Fresh tokens live only in this server-only table. Previously exposed legacy tokens are deliberately
-- invalidated, not grandfathered; the workspace owners below are told how to issue fresh links.

create table if not exists public."estimateSignLinks" (
  id text primary key
    check (char_length(id) = 64 and id ~ '^[a-f0-9]{64}$'),
  data jsonb not null default '{}'::jsonb,
  workspace_id text generated always as (data->>'workspaceId') stored,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists "estimateSignLinks_ws_idx"
  on public."estimateSignLinks" (workspace_id);
create unique index if not exists "estimateSignLinks_workspace_estimate_idx"
  on public."estimateSignLinks" (workspace_id, (data->>'estimateId'));
create unique index if not exists "estimateSignLinks_token_hash_idx"
  on public."estimateSignLinks" ((data->>'tokenHash'));
alter table public."estimateSignLinks" enable row level security;

insert into public.lf_rules (table_name, allowed_keys) values ('estimateSignLinks', '{}')
on conflict (table_name) do update set allowed_keys = '{}';

drop trigger if exists lf_guard on public."estimateSignLinks";
create trigger lf_guard before insert or update or delete on public."estimateSignLinks"
  for each row execute function public.lf_guard();

-- There is deliberately no browser read policy and no browser table privilege. Keep the server's
-- Supabase service role explicit as well as relying on the project's default table grants; deployments
-- that connect directly as postgres retain owner access.
revoke all on public."estimateSignLinks" from public, anon, authenticated, lf_sandbox;
grant select, insert, update, delete on public."estimateSignLinks" to service_role;

drop policy if exists two_step_login on public."estimateSignLinks";
create policy two_step_login on public."estimateSignLinks" as restrictive for all to authenticated
  using ((select private.lf_mfa_ok())) with check ((select private.lf_mfa_ok()));

-- Keep a blank overlay for schema parity. lf_sandbox has no SELECT privilege on the live collection,
-- so the reviewed-draft planner will not mark this server-only table writable.
do $$
begin
  if to_regclass('sandbox."estimateSignLinks"') is null then
    call sandbox.install_overlay('estimateSignLinks');
  end if;
end $$;

-- These links were previously stored on member-readable estimate rows, so copying the same bearer
-- credentials into a private table would keep already-disclosed links alive. Notify each workspace
-- owner first, then discard the old token fields. Owners/accountants/bookkeepers can issue fresh links
-- through the authenticated command; the original bearer URLs intentionally stop working.
with affected_workspaces as (
  select distinct e.data->>'workspaceId' as workspace_id
    from public.estimates e
   where nullif(e.data->>'workspaceId', '') is not null
     and nullif(e.data->>'signToken', '') is not null
), owners as (
  select w.id as workspace_id, nullif(btrim(w.data->>'uid'), '') as uid
    from public.workspaces w
  union
  select w.id, role_entry.key
    from public.workspaces w
    cross join lateral jsonb_each_text(
      case when jsonb_typeof(w.data->'roles') = 'object' then w.data->'roles' else '{}'::jsonb end
    ) as role_entry(key, value)
   where role_entry.value = 'owner'
  union
  select w.id, admin_entry.key
    from public.workspaces w
    cross join lateral jsonb_each(
      case when jsonb_typeof(w.data->'admins') = 'object' then w.data->'admins' else '{}'::jsonb end
    ) as admin_entry(key, value)
   where admin_entry.value = 'true'::jsonb
), owner_notices as (
  select distinct a.workspace_id, o.uid,
         'estimate-signing-links-invalidated:20261216090000'::text as event_key
    from affected_workspaces a
    join owners o on o.workspace_id = a.workspace_id
   where o.uid is not null
)
insert into public.notifications (id, data)
select 'n_' || substr(encode(sha256(convert_to(
         n.workspace_id || '|' || n.uid || '|' || n.event_key, 'UTF8')),
       'hex'), 1, 40),
       jsonb_build_object(
         'workspaceId', n.workspace_id,
         'uid', n.uid,
         'kind', 'estimate.signing_links_reset',
         'title', 'Estimate signing links reset for security',
         'message', 'Previously shared estimate signing links no longer work because their tokens were visible to workspace members. Ask an owner, accountant or bookkeeper to create a fresh link before sharing the estimate again. Estimates and signatures are unchanged.',
         'linkTab', 'estimates',
         'eventKey', n.event_key,
         'read', false,
         'createdAt', now()::text
       )
  from owner_notices n
on conflict (id) do nothing;

update public.estimates
   set data = data - 'signToken' - 'signTokenBy' - 'signTokenAt'
 where data ?| array['signToken', 'signTokenBy', 'signTokenAt'];

-- Do not let a browser writer add the legacy credential fields back to an estimate. Server commands
-- bypass lf_guard and now write only to estimateSignLinks.
update public.lf_rules
   set allowed_keys = array_remove(
     array_remove(
       array_remove(
         coalesce(allowed_keys, '{}') || array[
           'id', 'uid', 'workspaceId', 'customerId', 'customerName', 'number', 'amountCents', 'date',
           'expiryDate', 'status', 'convertedInvoiceId', 'orderedAt', 'orderedBy', 'customerReference',
           'signature', 'milestones', 'lines', 'metadata', 'notes', 'createdAt', 'updatedAt', 'currency',
           'description', 'recurrenceOccurrenceKey'
         ],
         'signToken'
       ),
       'signTokenBy'
     ),
     'signTokenAt'
   ),
   immutable_keys = coalesce(immutable_keys, '{}') || array['recurrenceOccurrenceKey']
 where table_name = 'estimates';

-- Draft overlays can contain an older copied credential too; discard it rather than carrying it forward.
update sandbox."estimates"
   set data = data - 'signToken' - 'signTokenBy' - 'signTokenAt'
 where data ?| array['signToken', 'signTokenBy', 'signTokenAt'];

-- PR-020 / OPEN-333: keep estimate-signing bearer credentials out of member-readable estimates.
-- The only copy of the live token is in a server-only row. A writer may ask the command API for the
-- link; a workspace member cannot read it through PostgREST or an estimate export.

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

-- Move any existing bearer tokens into the private collection before removing them from the public row.
-- The length-prefixed workspace portion makes the deterministic id unambiguous even when ids contain ':'.
insert into public."estimateSignLinks" (id, data)
select encode(sha256(convert_to(
         octet_length(convert_to(e.data->>'workspaceId', 'UTF8'))::text || ':' || (e.data->>'workspaceId') || e.id,
         'UTF8')),
       'hex'),
       jsonb_build_object(
         'workspaceId', e.data->>'workspaceId',
         'estimateId', e.id,
         'token', e.data->>'signToken',
         'tokenHash', encode(sha256(convert_to(e.data->>'signToken', 'UTF8')), 'hex'),
         'createdBy', coalesce(nullif(e.data->>'signTokenBy', ''), nullif(e.data->>'uid', ''), ''),
         'createdAt', coalesce(e.data->>'signTokenAt', e.data->>'createdAt', now()::text)
       )
  from public.estimates e
 where coalesce(e.data->>'workspaceId', '') <> ''
   and coalesce(e.data->>'signToken', '') ~ '^es_[a-f0-9]{48}$'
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

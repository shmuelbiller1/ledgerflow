-- The card a removed stock item leaves behind (#1319).
--
-- An item whose stock is gone may be removed, but its sales and bills stay in the books. Voiding such a sale puts the
-- goods' value back into Inventory, so the card has to come back with it, or the books hold stock no card shows. The
-- server keeps the removed card here, one row per workspace and item, and puts it back when its stock moves again.
--
-- Written and read only by the server, like `deletedProjects`. Nothing in it is a book entry.

create table public."deletedItems" (
  id text primary key
    check (char_length(id) between 1 and 260 and id !~ '[[:space:][:cntrl:]]'),
  data jsonb not null default '{}'::jsonb,
  workspace_id text generated always as (data->>'workspaceId') stored,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index "deletedItems_ws_idx" on public."deletedItems" (workspace_id);
alter table public."deletedItems" enable row level security;

-- the card is kept whole inside `item`, so a field added to a card later is still restored
insert into public.lf_rules (table_name, allowed_keys, immutable_keys) values
  ('deletedItems', '{id,workspaceId,item,deletedAt,deletedBy}', '{id,workspaceId}');

create trigger lf_guard before insert or update or delete on public."deletedItems"
  for each row execute function public.lf_guard();

-- no read or write policy: only the server reaches this table. Every RLS table carries the two-step policy (A8-010).
create policy two_step_login on public."deletedItems" as restrictive for all to authenticated
  using ((select private.lf_mfa_ok())) with check ((select private.lf_mfa_ok()));

revoke all on public."deletedItems" from anon, authenticated;

-- every document table has an overlay copy (supabase/tests/rls.test.sql). It is not in sandbox.has_live_book_read, so
-- an assistant's draft cannot read the kept cards.
call sandbox.install_overlay('deletedItems');

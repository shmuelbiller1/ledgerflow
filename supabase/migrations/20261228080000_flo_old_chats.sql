-- Flo old chats: saved by default for 365 days, per person AND workspace, separate from memory use.
-- Existing saved messages stay as one older chat named 'legacy'. No memory switch is changed.
-- A deleted chat row keeps only an empty title as a short tombstone (24 hours, enforced by the app).
alter table assistant."memorySettings" add column if not exists keep_chats boolean not null default true;
-- The moment keeping chats was last turned off/on (epoch until changed), so a turn that began before
-- the change saves nothing.
alter table assistant."memorySettings" add column if not exists chats_updated_at timestamptz not null default 'epoch'::timestamptz;
-- The moment the person deleted every chat; an earlier turn cannot bring one back.
alter table assistant."memorySettings" add column if not exists chats_cleared_at timestamptz;

alter table assistant."conversationMessages" add column if not exists chat_id text not null default 'legacy';
do $$
begin
  if not exists (
    select 1 from pg_constraint where conname = 'conversationMessages_chat_id_check'
      and conrelid = 'assistant."conversationMessages"'::regclass
  ) then
    alter table assistant."conversationMessages"
      add constraint "conversationMessages_chat_id_check" check (length(chat_id) between 1 and 64);
  end if;
end $$;
create index if not exists "conversationMessages_chat" on assistant."conversationMessages" (workspace_id, user_id, chat_id, seq);

create table if not exists assistant."conversationChats" (
  workspace_id text not null,
  user_id text not null,
  chat_id text not null check (length(chat_id) between 1 and 64),
  title text not null default '' check (length(title) <= 200),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  -- set when the chat is deleted; a turn still being answered cannot bring it back
  deleted_at timestamptz,
  primary key (workspace_id, user_id, chat_id)
);
create index if not exists "conversationChats_list" on assistant."conversationChats" (workspace_id, user_id, updated_at desc) where deleted_at is null;

-- Messages already saved for people with memory on stay, as one older chat.
insert into assistant."conversationChats" (workspace_id, user_id, chat_id, title, created_at, updated_at)
select workspace_id, user_id, 'legacy', '', min(created_at), max(created_at)
from assistant."conversationMessages"
group by workspace_id, user_id
on conflict (workspace_id, user_id, chat_id) do nothing;

do $$
declare t text;
begin
  foreach t in array array['conversationChats'] loop
    execute format('revoke all on assistant.%I from public, anon, authenticated, service_role', t);
    if exists (select 1 from pg_roles where rolname = 'lf_sandbox') then
      execute format('revoke all on assistant.%I from lf_sandbox', t);
    end if;
    execute format('alter table assistant.%I enable row level security', t);
  end loop;
end $$;

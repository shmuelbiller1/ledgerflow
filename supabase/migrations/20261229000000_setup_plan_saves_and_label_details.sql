-- Setup part 1: one server save per workspace remembers its progress and waiting connected-AI plans.
-- Also allows the optional `details` kept once on a label value (DimensionNode).
update public.lf_rules
set allowed_keys = coalesce(allowed_keys, '{}') || array['details']
where table_name = 'dimensionNodes' and not ('details' = any(coalesce(allowed_keys, '{}')));

create table if not exists public."setupPlanSaves" (
  id text primary key
    check (char_length(id) between 1 and 240 and id !~ '[[:space:][:cntrl:]]'),
  data jsonb not null default '{}'::jsonb,
  workspace_id text generated always as (data->>'workspaceId') stored,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists "setupPlanSaves_workspace_idx"
  on public."setupPlanSaves" (workspace_id);

insert into public.lf_rules (table_name, allowed_keys) values
  ('setupPlanSaves', '{workspaceId,planHash,status,lockedBy,lockedAt,steps,result,updatedAt,lastError,pending}')
on conflict (table_name) do update set allowed_keys = excluded.allowed_keys;

do $$
begin
  alter table public."setupPlanSaves" enable row level security;
  drop trigger if exists lf_guard on public."setupPlanSaves";
  create trigger lf_guard before insert or update or delete on public."setupPlanSaves"
    for each row execute function public.lf_guard();
  revoke all on public."setupPlanSaves" from public, anon, authenticated, service_role;
  drop policy if exists two_step_login on public."setupPlanSaves";
  create policy two_step_login on public."setupPlanSaves" as restrictive for all to authenticated
    using ((select private.lf_mfa_ok())) with check ((select private.lf_mfa_ok()));
end $$;

do $$
begin
  if to_regclass('sandbox."setupPlanSaves"') is null then
    call sandbox.install_overlay('setupPlanSaves');
  else
    call sandbox.configure_overlay_reads('setupPlanSaves');
  end if;
end $$;

comment on table public."setupPlanSaves" is
  'Private setup save progress and pending connected-AI setup plans: one row per workspace. Server only; no book record.';

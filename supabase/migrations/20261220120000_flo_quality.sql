-- FLO-Q (#1456): storage for Flo quality — executions, feedback, improvement opportunities, the
-- controlled-access log, emergency grants, synthetic regression cases and per-person preferences.
--
-- Why new tables instead of columns on `billingLedgerTraces`: the billing trace is a financial record
-- with its own retention, and deleting it would break AI-credit accounting. These tables hold the
-- quality projection (linked by `executionId`) with D1's shorter retention: metadata 90 days, cleaned
-- diagnostics 30 days, support content 30 days after the case closes. The accounting audit and ledger
-- are never touched by this retention.
--
-- Every table is server-written. The browser gets SELECT (so a broad grant cannot widen access later)
-- but there is no permissive policy, so it sees zero rows; writes are refused by `lf_rules` having no
-- allowed keys. The access log is append-only at the database level.
--
-- Safe to run twice.

do $$
declare
  t text;
  tables text[] := array[
    'floExecutions', 'floFeedback', 'floOpportunities', 'floAccessLog',
    'floEmergencyAccess', 'floRegressionCases', 'floProposalOutcomes', 'floPreferences'
  ];
begin
  foreach t in array tables loop
    execute format($f$
      create table if not exists public.%I (
        id text primary key
          check (char_length(id) between 1 and 200 and id !~ '[[:space:][:cntrl:]]'),
        data jsonb not null default '{}'::jsonb,
        workspace_id text generated always as (data->>'workspaceId') stored,
        created_at timestamptz not null default now(),
        updated_at timestamptz not null default now()
      )$f$, t);
    execute format('create index if not exists %I on public.%I (workspace_id)', t || '_ws_idx', t);
    execute format('alter table public.%I enable row level security', t);
    -- No allowed keys: a browser write is refused even if a broad grant is added later.
    execute format('insert into public.lf_rules (table_name, allowed_keys) values (%L, ''{}'') on conflict (table_name) do update set allowed_keys = ''{}''', t);
    execute format('drop trigger if exists lf_guard on public.%I', t);
    execute format('create trigger lf_guard before insert or update or delete on public.%I for each row execute function public.lf_guard()', t);
    execute format('revoke all on public.%I from public, anon, authenticated, service_role', t);
    execute format('grant select on public.%I to authenticated', t);
    execute format('drop policy if exists two_step_login on public.%I', t);
    execute format('create policy two_step_login on public.%I as restrictive for all to authenticated using ((select private.lf_mfa_ok())) with check ((select private.lf_mfa_ok()))', t);
  end loop;
end $$;

-- Time-window reads for the developer pages and the retention sweeper.
create index if not exists "floExecutions_created_idx" on public."floExecutions" ((data->>'createdAt'));
create index if not exists "floExecutions_plan_idx" on public."floExecutions" ((data->>'plan'), (data->>'createdAt'));
create index if not exists "floExecutions_metadata_expiry_idx" on public."floExecutions" ((data->'retention'->>'metadataExpiresAt'));
create index if not exists "floExecutions_diagnostics_expiry_idx" on public."floExecutions" ((data->'retention'->>'diagnosticsExpiresAt'));
create index if not exists "floFeedback_execution_idx" on public."floFeedback" ((data->>'executionId'));
create index if not exists "floFeedback_ticket_idx" on public."floFeedback" ((data->>'ticketId'));
create index if not exists "floFeedback_created_idx" on public."floFeedback" ((data->>'createdAt'));
create index if not exists "floOpportunities_status_idx" on public."floOpportunities" ((data->>'status'), (data->>'severity'));
create index if not exists "floAccessLog_at_idx" on public."floAccessLog" ((data->>'at'));
create index if not exists "floAccessLog_actor_idx" on public."floAccessLog" ((data->>'actorUid'), (data->>'at'));
create index if not exists "floAccessLog_workspace_idx" on public."floAccessLog" ((data->>'workspaceId'), (data->>'at'));
create index if not exists "floEmergencyAccess_expires_idx" on public."floEmergencyAccess" ((data->>'status'), (data->>'expiresAt'));
create index if not exists "floEmergencyAccess_actor_idx" on public."floEmergencyAccess" ((data->>'actorUid'));
create index if not exists "floProposalOutcomes_execution_idx" on public."floProposalOutcomes" ((data->>'executionId'));
create index if not exists "floProposalOutcomes_state_idx" on public."floProposalOutcomes" ((data->>'state'), (data->>'createdAt'));
create index if not exists "floPreferences_uid_idx" on public."floPreferences" ((data->>'uid'));

-- The access history must not be editable, even by a server bug: only INSERT is possible for a row, so
-- a deleted or changed view is detectable, not just discouraged. The hash chain (prevHash/entryHash,
-- computed in src/lib/floQuality/access.ts) makes a gap visible to verifyAccessLogChain.
create or replace function public.lf_flo_access_log_immutable() returns trigger
language plpgsql
as $$
begin
  raise exception 'The Flo access log is append-only' using errcode = '42501';
end $$;

drop trigger if exists flo_access_log_immutable on public."floAccessLog";
create trigger flo_access_log_immutable before update or delete on public."floAccessLog"
  for each row execute function public.lf_flo_access_log_immutable();

-- A regression case is a reviewed artifact; the suite reader only accepts approved rows. Nothing here
-- can change a ledger, an audit row or an AI credit.
comment on table public."floExecutions" is 'FLO-Q: technical quality projection per Flo execution (linked to billingLedgerTraces by executionId). No question, answer, amount or name.';
comment on table public."floAccessLog" is 'FLO-Q: every admin view of Flo customer data, hash-chained and append-only.';
comment on table public."floEmergencyAccess" is 'FLO-Q: time-boxed, read-only emergency grants; they never enable recording.';

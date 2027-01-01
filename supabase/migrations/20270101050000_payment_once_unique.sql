-- Payment-once: one payment row per workspace and operation id (top-level or payout transfer id).
create unique index if not exists payments_workspace_operation_unique
  on public.payments (
    workspace_id,
    (coalesce(data->>'operationId', data->'payoutTransfer'->>'operationId'))
  )
  where coalesce(data->>'operationId', data->'payoutTransfer'->>'operationId') is not null;

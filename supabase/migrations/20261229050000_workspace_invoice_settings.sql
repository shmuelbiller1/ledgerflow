-- Setup approval saves the invoice prefix and default notes on the workspace row (`invoicePrefix`,
-- `defaultNotes`, and nested `invoiceSettings`). The row guard checks every field of a workspace, so
-- these fields must be known to it. Setup approval writes them on the workspace row.
-- Safe to run twice.
update public.lf_rules
set allowed_keys = coalesce(allowed_keys, '{}') || array['invoicePrefix', 'defaultNotes', 'invoiceSettings']
where table_name = 'workspaces'
  and not ('invoicePrefix' = any(coalesce(allowed_keys, '{}'))
    and 'defaultNotes' = any(coalesce(allowed_keys, '{}'))
    and 'invoiceSettings' = any(coalesce(allowed_keys, '{}')));

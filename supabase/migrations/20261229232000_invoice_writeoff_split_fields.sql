-- TB-21: a write-off now keeps its own figures on the invoice: paidExcludesWriteOff (the paid/settled
-- counters already exclude writtenOffCents) and writtenOffBaseCents (what the write-off cleared in the
-- books' currency). Both are server-written: allowed so later user saves still pass, immutable so a
-- browser may not change them, and named in the settlement guard like every other settlement field.

update public.lf_rules
set allowed_keys = coalesce(allowed_keys, '{}') || array['paidExcludesWriteOff', 'writtenOffBaseCents'],
    immutable_keys = coalesce(immutable_keys, '{}') || array['paidExcludesWriteOff', 'writtenOffBaseCents']
where table_name = 'invoices' and not ('paidExcludesWriteOff' = any(coalesce(allowed_keys, '{}')));

create or replace function public.lf_document_settlement_guard() returns trigger
language plpgsql security definer set search_path = public
as $$
declare
  new_status text;
  old_status text;
begin
  if not public.lf_is_client() then
    return coalesce(new, old);
  end if;

  if tg_op = 'INSERT' then
    new_status := lower(coalesce(new.data->>'status', 'draft'));
    if new_status in ('paid', 'partially_paid', 'partial', 'applied') then
      raise exception 'Document settlement status "%" can only be recorded by the server ledger', new_status
        using errcode = '42501';
    end if;
    if coalesce((new.data->>'amountPaidCents')::numeric, 0) <> 0
       or coalesce((new.data->>'settledByRecordsCents')::numeric, 0) <> 0
       or coalesce((new.data->>'settledByRecordsBaseCents')::numeric, 0) <> 0
       or coalesce((new.data->>'writtenOffCents')::numeric, 0) <> 0
       or coalesce((new.data->>'writtenOffBaseCents')::numeric, 0) <> 0
       or coalesce((new.data->>'paidExcludesWriteOff')::boolean, false)
       or coalesce((new.data->>'refundedCents')::numeric, 0) <> 0
       or coalesce((new.data->>'posted')::boolean, false)
       or new.data ? 'writeOffTransactionId'
       or new.data ? 'writeOffReversalTransactionId'
       or new.data ? 'revenueSchedule'
       or new.data ? 'prepaidSchedule'
       or new.data ? 'paidAt'
       or new.data ? 'paymentDate' then
      raise exception 'Settlement and posting fields on % are written only by the server ledger', tg_table_name
        using errcode = '42501';
    end if;
    if tg_table_name in ('creditNotes', 'vendorCredits')
       and new.data ? 'remainingCents'
       and coalesce((new.data->>'remainingCents')::numeric, 0) <> coalesce((new.data->>'amountCents')::numeric, 0) then
      raise exception 'Credit remaining balance is managed only by the server ledger'
        using errcode = '42501';
    end if;
  elsif tg_op = 'UPDATE' then
    new_status := lower(coalesce(new.data->>'status', ''));
    old_status := lower(coalesce(old.data->>'status', ''));
    if new_status is distinct from old_status
       and (new_status in ('paid', 'partially_paid', 'partial', 'applied')
            or old_status in ('paid', 'partially_paid', 'partial', 'applied')) then
      raise exception 'Document settlement status transitions ("%s" -> "%s") are managed only by the server ledger', old_status, new_status
        using errcode = '42501';
    end if;
    if (old.data->'amountPaidCents') is distinct from (new.data->'amountPaidCents')
       or (old.data->'settledByRecordsCents') is distinct from (new.data->'settledByRecordsCents')
       or (old.data->'settledByRecordsBaseCents') is distinct from (new.data->'settledByRecordsBaseCents')
       or (old.data->'writtenOffCents') is distinct from (new.data->'writtenOffCents')
       or (old.data->'writtenOffBaseCents') is distinct from (new.data->'writtenOffBaseCents')
       or (old.data->'paidExcludesWriteOff') is distinct from (new.data->'paidExcludesWriteOff')
       or (old.data->'refundedCents') is distinct from (new.data->'refundedCents')
       or (old.data->'writeOffTransactionId') is distinct from (new.data->'writeOffTransactionId')
       or (old.data->'writeOffReversalTransactionId') is distinct from (new.data->'writeOffReversalTransactionId')
       or (old.data->'revenueSchedule') is distinct from (new.data->'revenueSchedule')
       or (old.data->'prepaidSchedule') is distinct from (new.data->'prepaidSchedule')
       or (old.data->'paidAt') is distinct from (new.data->'paidAt')
       or (old.data->'paymentDate') is distinct from (new.data->'paymentDate')
       or (old.data->'posted') is distinct from (new.data->'posted')
       or (old.data->'remainingCents') is distinct from (new.data->'remainingCents') then
      raise exception 'Settlement and posting fields on % are written only by the server ledger', tg_table_name
        using errcode = '42501';
    end if;
  end if;

  return coalesce(new, old);
end;
$$;

revoke execute on function public.lf_document_settlement_guard() from public, anon, authenticated;

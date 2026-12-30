-- Protect the ledger-evidence relationship on public.documents from browser insert/update.
-- Plain uploaded attachment metadata (name, file, tags and record links) stays outside this
-- protected-field list; the ledger link is server-managed and must point at a posted entry.
create or replace function public.lf_documents_kind_guard() returns trigger
language plpgsql set search_path = ''
as $$
declare
  forbidden_keys text[] := array[
    'kind', 'sets', 'record', 'stage', 'lines', 'assignee', 'dueDate',
    'paidRunId', 'hours', 'minutes', 'person', 'billable', 'invoiceId',
    'employeeId', 'rateCents', 'status', 'linkedTransactionId'
  ];
  k text;
begin
  if public.lf_is_client() then
    if tg_op = 'UPDATE' and coalesce(old.data->>'kind', '') <> '' then
      raise exception 'Server-managed document records (%) can only be changed through the server', old.data->>'kind'
        using errcode = '42501';
    end if;
    if coalesce(new.data->>'kind', '') <> '' then
      raise exception 'Server-managed document records (%) can only be created through the server', new.data->>'kind'
        using errcode = '42501';
    end if;
    foreach k in array forbidden_keys loop
      if tg_op = 'INSERT' and (new.data ? k) and new.data->k is not null then
        raise exception 'Field "%" on documents is managed by the server', k
          using errcode = '42501';
      end if;
      if tg_op = 'UPDATE' and (new.data->k is distinct from old.data->k) then
        raise exception 'Field "%" on documents is managed by the server', k
          using errcode = '42501';
      end if;
    end loop;
  end if;
  return new;
end;
$$;

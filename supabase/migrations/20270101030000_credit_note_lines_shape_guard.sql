-- Credit note lines from a browser write must have the same size and shape the API accepts.
-- The row guard allows the top-level `lines` key (20261230020000); this checks what is inside it:
-- a list of at most 500 objects, each with the CreditNoteSchema line fields and whole-cent amounts.

create or replace function public.lf_credit_note_lines_guard() returns trigger
language plpgsql security definer set search_path = public
as $$
declare
  lines jsonb;
  ln jsonb;
  k text;
  index integer := 0;
  amount_text text;
begin
  if not public.lf_is_client() then
    return new;
  end if;
  if new.data is null or not (new.data ? 'lines') then
    return new;
  end if;
  lines := new.data->'lines';
  if lines is null or lines = 'null'::jsonb then
    return new;
  end if;
  if jsonb_typeof(lines) is distinct from 'array' then
    raise exception 'Credit note lines must be a list' using errcode = '23514';
  end if;
  if jsonb_array_length(lines) > 500 then
    raise exception 'A credit note can have at most 500 lines' using errcode = '23514';
  end if;

  for ln in select value from jsonb_array_elements(lines) loop
    index := index + 1;
    if jsonb_typeof(ln) is distinct from 'object' then
      raise exception 'Credit note line % must be an object', index using errcode = '23514';
    end if;
    for k in select jsonb_object_keys(ln) loop
      if k not in ('description', 'quantity', 'rateCents', 'amountCents', 'accountId', 'dimensions') then
        raise exception 'Field "%" is not allowed on a credit note line', k using errcode = '42501';
      end if;
    end loop;
    amount_text := coalesce(ln->>'amountCents', '');
    if amount_text !~ '^[0-9]+$' then
      raise exception 'Credit note line % must have a non-negative whole-cent amountCents', index using errcode = '23514';
    end if;
    if ln ? 'description' and ln->'description' <> 'null'::jsonb and jsonb_typeof(ln->'description') <> 'string' then
      raise exception 'Credit note line % description must be text', index using errcode = '23514';
    end if;
    if ln ? 'accountId' and ln->'accountId' <> 'null'::jsonb and jsonb_typeof(ln->'accountId') <> 'string' then
      raise exception 'Credit note line % accountId must be text', index using errcode = '23514';
    end if;
    if ln ? 'quantity' and ln->'quantity' <> 'null'::jsonb then
      if jsonb_typeof(ln->'quantity') <> 'number' or (ln->>'quantity')::numeric <= 0 then
        raise exception 'Credit note line % quantity must be a positive number', index using errcode = '23514';
      end if;
    end if;
    if ln ? 'rateCents' and ln->'rateCents' <> 'null'::jsonb then
      if jsonb_typeof(ln->'rateCents') <> 'number' or (ln->>'rateCents')::numeric < 0
         or (ln->>'rateCents')::numeric <> trunc((ln->>'rateCents')::numeric) then
        raise exception 'Credit note line % rateCents must be a non-negative whole number of cents', index using errcode = '23514';
      end if;
    end if;
    if ln ? 'dimensions' and ln->'dimensions' <> 'null'::jsonb then
      if jsonb_typeof(ln->'dimensions') <> 'object' then
        raise exception 'Credit note line % dimensions must be a label map', index using errcode = '23514';
      end if;
      for k in select jsonb_object_keys(ln->'dimensions') loop
        if jsonb_typeof(ln->'dimensions'->k) <> 'string' then
          raise exception 'Credit note line % dimensions values must be text', index using errcode = '23514';
        end if;
      end loop;
    end if;
  end loop;

  return new;
end;
$$;

revoke execute on function public.lf_credit_note_lines_guard() from public, anon, authenticated;

drop trigger if exists lf_credit_note_lines_guard on public."creditNotes";
create trigger lf_credit_note_lines_guard before insert or update on public."creditNotes"
  for each row execute function public.lf_credit_note_lines_guard();

-- The sandbox mirror carries the same row guard, as the overlay trigger parity check requires.
drop trigger if exists lf_credit_note_lines_guard on sandbox."creditNotes";
create trigger lf_credit_note_lines_guard before insert or update on sandbox."creditNotes"
  for each row execute function public.lf_credit_note_lines_guard();

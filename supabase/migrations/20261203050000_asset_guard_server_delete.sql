-- SEC-11 (3 Dec): the fixed-asset guard (20261116000000, A7N-06 / A8-012) ended with `return new;` for every
-- operation. On a DELETE there is no new row, so for the server (not a browser client) the trigger returned NULL
-- and Postgres silently skipped the delete: `delete from public.assets` answered DELETE 0. A restore therefore
-- could not remove an asset the backup does not have (it came back after the restore), and wiping a workspace
-- left its assets behind. Same function, same browser rules; a delete now returns the old row.
-- The trigger on public.assets and sandbox.assets keeps pointing at this function, so only the function changes.

create or replace function public.lf_asset_accounting_guard() returns trigger
language plpgsql set search_path = ''
as $$
declare
  protected_keys text[] := array[
    'depreciatedThrough',
    'lastDepreciationTransactionId',
    'disposedOn',
    'disposalProceedsCents',
    'disposalGainLossCents',
    'disposalTransactionId',
    'partialDisposals',
    'transfers',
    'placedInService'
  ];
  k text;
begin
  if public.lf_is_client() then
    if tg_op = 'DELETE' then
      if coalesce((old.data->>'accumulatedDepreciationCents')::bigint, 0) > 0
         or coalesce(old.data->>'depreciatedThrough', '') <> ''
         or coalesce(old.data->>'status', '') = 'disposed'
         or coalesce(old.data->>'disposalTransactionId', '') <> ''
         or jsonb_array_length(coalesce(old.data->'partialDisposals', '[]'::jsonb)) > 0
         or jsonb_array_length(coalesce(old.data->'transfers', '[]'::jsonb)) > 0
         or (old.data ? 'placedInService' and old.data->'placedInService' is not null) then
        raise exception 'Assets with posted depreciation, disposals, transfers, or placed-in-service entries cannot be deleted directly'
          using errcode = '42501';
      end if;
      return old;
    end if;

    if tg_op = 'INSERT' then
      if coalesce(new.data->>'status', '') = 'disposed' then
        raise exception 'Assets cannot be created as disposed directly from the browser'
          using errcode = '42501';
      end if;
      if (new.data ? 'accumulatedDepreciationCents')
         and coalesce((new.data->>'accumulatedDepreciationCents')::bigint, 0) <> 0 then
        raise exception 'accumulatedDepreciationCents must start at 0 for browser-created assets'
          using errcode = '42501';
      end if;
      foreach k in array protected_keys loop
        if (new.data ? k) and new.data->k is not null and new.data->k <> '[]'::jsonb then
          raise exception 'Asset accounting field "%" is managed by the server', k
            using errcode = '42501';
        end if;
      end loop;
    elsif tg_op = 'UPDATE' then
      if (new.data->'accumulatedDepreciationCents') is distinct from (old.data->'accumulatedDepreciationCents') then
        raise exception 'accumulatedDepreciationCents is managed by the server'
          using errcode = '42501';
      end if;
      if (new.data->>'status') is distinct from (old.data->>'status')
         and (coalesce(new.data->>'status', '') = 'disposed'
              or coalesce(old.data->>'status', '') = 'disposed'
              or coalesce(old.data->>'status', '') = 'in_progress') then
        raise exception 'Asset lifecycle status transitions must go through the server'
          using errcode = '42501';
      end if;
      foreach k in array protected_keys loop
        if (new.data->k) is distinct from (old.data->k) then
          raise exception 'Asset accounting field "%" is managed by the server', k
            using errcode = '42501';
        end if;
      end loop;
    end if;
  end if;
  -- a DELETE has no new row: returning it (NULL) silently cancelled every server-side delete (SEC-11)
  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end;
$$;

-- #1513 LB-28, second step: move the codes of links already sent off the invoice and customer rows, which every
-- member reads, into "publicLinkCodes", which only the server reads. Apply after the server that reads that table
-- is deployed: until then the codes on the rows are the only ones the running app knows. Safe to run again.
-- A code is taken off a row only when the record has a row in the table, so no link stops working.

insert into public."publicLinkCodes" (id, data)
select 'pay_' || i.id,
       jsonb_build_object('workspaceId', i.workspace_id, 'kind', 'invoice', 'recordId', i.id,
                          'code', i.data->>'paymentToken', 'createdAt', now())
  from public.invoices i
 where coalesce(i.data->>'paymentToken', '') <> '' and i.workspace_id is not null and char_length('pay_' || i.id) <= 200
on conflict do nothing;

insert into public."publicLinkCodes" (id, data)
select 'portal_' || c.id,
       jsonb_build_object('workspaceId', c.workspace_id, 'kind', 'customer', 'recordId', c.id,
                          'code', c.data->>'portalToken', 'createdAt', now())
  from public.customers c
 where coalesce(c.data->>'portalToken', '') <> '' and c.workspace_id is not null and char_length('portal_' || c.id) <= 200
on conflict do nothing;

update public.invoices i set data = i.data - 'paymentToken'
 where i.data ? 'paymentToken'
   and exists (select 1 from public."publicLinkCodes" l
                where l.id = 'pay_' || i.id and l.workspace_id = i.workspace_id);

update public.customers c set data = c.data - 'portalToken'
 where c.data ? 'portalToken'
   and exists (select 1 from public."publicLinkCodes" l
                where l.id = 'portal_' || c.id and l.workspace_id = c.workspace_id);

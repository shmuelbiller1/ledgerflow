-- Row level security tests (replaces the Firestore rules emulator tests).
-- Run against a database with the migrations applied:
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f supabase/tests/rls.test.sql
-- Every check raises an exception when the result is not the expected one, and the
-- whole run is rolled back, so it can run against any database without leaving data.

begin;

create function pg_temp.as_user(uid text) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims',
    json_build_object('role', 'authenticated', 'sub', uid, 'email', uid || '@test.local')::text, true);
  execute 'set local role authenticated';
end $$;

create function pg_temp.expect_denied(label text, uid text, stmt text) returns void language plpgsql as $$
declare denied boolean := false;
begin
  perform pg_temp.as_user(uid);
  begin
    execute stmt;
  exception when others then
    denied := true;
  end;
  execute 'reset role';
  if not denied then
    raise exception 'FAIL %: expected to be refused, but it succeeded', label;
  end if;
end $$;

-- Former positive client-write cases now test the stronger boundary. Run the same statements
-- as the server for fixtures and for the RPC merge/increment semantics asserted below.
create function pg_temp.expect_server_only_write(label text, uid text, stmt text) returns void language plpgsql as $$
begin
  perform pg_temp.expect_denied(label || ' must use the server', uid, stmt);
  perform set_config('request.jwt.claims', '', true);
  execute stmt;
end $$;

create function pg_temp.expect_count(label text, uid text, q text, expected bigint) returns void language plpgsql as $$
declare n bigint;
begin
  perform pg_temp.as_user(uid);
  execute q into n;
  execute 'reset role';
  if n is distinct from expected then
    raise exception 'FAIL %: expected %, got %', label, expected, n;
  end if;
end $$;

create function pg_temp.expect_value(label text, q text, expected text) returns void language plpgsql as $$
declare v text;
begin
  execute q into v;
  if v is distinct from expected then
    raise exception 'FAIL %: expected %, got %', label, expected, v;
  end if;
end $$;

-- workspace ws1: owner u-owner; accountant u-acct; bookkeeper u-book; viewer u-view. u-out is an outsider.
select pg_temp.expect_server_only_write('owner creates workspace', 'u-owner',
  $$insert into workspaces(id,data) values ('ws1', '{"uid":"u-owner","name":"Acme","roles":{"u-acct":"accountant","u-book":"bookkeeper","u-view":"viewer"}}')$$);
select pg_temp.expect_denied('create a workspace owned by someone else', 'u-out',
  $$insert into workspaces(id,data) values ('ws-x', '{"uid":"u-owner","name":"X"}')$$);
select pg_temp.expect_denied('create a workspace on a paid plan', 'u-out',
  $$insert into workspaces(id,data) values ('ws-y', '{"uid":"u-out","name":"Y","plan":"enterprise"}')$$);

-- Documents are server-posted: members read, but every browser write uses the command API.
do $$ begin
  perform set_config('request.jwt.claims', '', true);
  insert into invoices(id,data) values
    ('inv1', '{"workspaceId":"ws1","status":"sent","date":"2026-03-01","amountCents":1000}'),
    ('inv4', '{"workspaceId":"ws1","status":"draft","date":"2026-03-02"}');
  insert into bills(id,data) values
    ('bill-command-draft', '{"workspaceId":"ws1","status":"draft","date":"2026-03-02"}');
  insert into "creditNotes"(id,data) values
    ('creditnote-command-draft', '{"workspaceId":"ws1","status":"draft","date":"2026-03-02"}');
  insert into "vendorCredits"(id,data) values
    ('vendorcredit-command-draft', '{"workspaceId":"ws1","status":"draft","date":"2026-03-02"}');
end $$;
select pg_temp.expect_count('viewer reads invoices', 'u-view', 'select count(*) from invoices', 2);
select pg_temp.expect_count('outsider reads invoices', 'u-out', 'select count(*) from invoices', 0);
select pg_temp.expect_denied('bookkeeper cannot insert an invoice directly', 'u-book',
  $$insert into invoices(id,data) values ('inv2', '{"workspaceId":"ws1","status":"draft","date":"2026-03-01"}')$$);
-- #842: a pending invite carries its secret token; only the owner may read it from the browser.
do $$ begin
  perform set_config('request.jwt.claims', '', true);
  insert into invites(id,data) values ('inv-secret', '{"workspaceId":"ws1","email":"new@test.local","role":"accountant","token":"secret-token"}');
end $$;
select pg_temp.expect_count('owner reads the pending invite', 'u-owner', 'select count(*) from invites', 1);
select pg_temp.expect_count('accountant cannot read invite tokens', 'u-acct', 'select count(*) from invites', 0);
select pg_temp.expect_count('viewer cannot read invite tokens', 'u-view', 'select count(*) from invites', 0);
select pg_temp.expect_count('outsider cannot read invite tokens', 'u-out', 'select count(*) from invites', 0);
select pg_temp.expect_denied('viewer cannot insert an invoice directly', 'u-view',
  $$insert into invoices(id,data) values ('inv3', '{"workspaceId":"ws1","status":"draft"}')$$);
select pg_temp.expect_denied('outsider cannot write an invoice into ws1', 'u-out',
  $$insert into invoices(id,data) values ('inv5', '{"workspaceId":"ws1","status":"draft"}')$$);
select pg_temp.expect_denied('browser cannot move a document to another workspace', 'u-book',
  $$select lf_update('invoices','inv1','{"workspaceId":"ws2"}'::jsonb)$$);
select pg_temp.expect_denied('browser cannot delete an issued invoice', 'u-book', $$select lf_delete('invoices','inv1')$$);
select pg_temp.expect_denied('browser cannot delete a draft invoice either', 'u-book', $$select lf_delete('invoices','inv4')$$);
-- Check raw Postgres DML as well as the Firestore-compatible helper RPCs. The draft rows avoid
-- unrelated issued-document/settlement guards, so these fail specifically at the server-only door.
select pg_temp.expect_denied('browser cannot directly update an invoice', 'u-book',
  $$update public.invoices set data = data where id = 'inv4'$$);
select pg_temp.expect_denied('browser cannot directly delete a draft invoice', 'u-book',
  $$delete from public.invoices where id = 'inv4'$$);
select pg_temp.expect_denied('browser cannot directly update a bill', 'u-book',
  $$update public.bills set data = data where id = 'bill-command-draft'$$);
select pg_temp.expect_denied('browser cannot directly delete a draft bill', 'u-book',
  $$delete from public.bills where id = 'bill-command-draft'$$);
select pg_temp.expect_denied('browser cannot directly update a credit note', 'u-book',
  $$update public."creditNotes" set data = data where id = 'creditnote-command-draft'$$);
select pg_temp.expect_denied('browser cannot directly delete a draft credit note', 'u-book',
  $$delete from public."creditNotes" where id = 'creditnote-command-draft'$$);
select pg_temp.expect_denied('browser cannot directly update a vendor credit', 'u-book',
  $$update public."vendorCredits" set data = data where id = 'vendorcredit-command-draft'$$);
select pg_temp.expect_denied('browser cannot directly delete a draft vendor credit', 'u-book',
  $$delete from public."vendorCredits" where id = 'vendorcredit-command-draft'$$);

-- lock date
select pg_temp.expect_denied('bookkeeper sets the lock date', 'u-book',
  $$select lf_update('workspaces','ws1','{"lockDate":"2026-01-31"}'::jsonb)$$);
select pg_temp.expect_denied('accountant sets the lock date from the browser (closing goes through the server)', 'u-acct',
  $$select lf_update('workspaces','ws1','{"lockDate":"2026-01-31"}'::jsonb)$$);
do $$ begin
  perform set_config('request.jwt.claims', '', true);
  update workspaces set data = data || '{"lockDate":"2026-01-31"}'::jsonb where id = 'ws1';
end $$;
-- C-1: transactions are written only by the server, never from the browser (even in an open period)
select pg_temp.expect_denied('browser writes transaction in a locked period', 'u-book',
  $$insert into transactions(id,data) values ('tx1', '{"workspaceId":"ws1","date":"2026-01-15","lines":[]}')$$);
select pg_temp.expect_denied('browser writes transaction in an open period', 'u-owner',
  $$insert into transactions(id,data) values ('tx3', '{"workspaceId":"ws1","date":"2026-02-01","status":"draft","lines":[]}')$$);
-- Document dates are checked by the server command, not by direct browser writes.
select pg_temp.expect_denied('browser cannot insert an invoice in a locked period', 'u-book',
  $$insert into invoices(id,data) values ('inv-lock-1', '{"workspaceId":"ws1","date":"2026-01-15","status":"draft","amountCents":100}')$$);
select pg_temp.expect_denied('browser cannot insert a document with an empty date', 'u-book',
  $$insert into invoices(id,data) values ('inv-lock-2', '{"workspaceId":"ws1","date":"","status":"draft","amountCents":100}')$$);
select pg_temp.expect_denied('browser cannot insert an invoice in an open period', 'u-book',
  $$insert into invoices(id,data) values ('inv-lock-3', '{"workspaceId":"ws1","date":"2026-02-01","status":"draft","amountCents":100}')$$);
select pg_temp.expect_denied('browser cannot change a document date directly', 'u-book',
  $$select lf_update('invoices','inv1','{"date":"2026-01-10"}'::jsonb)$$);

-- soft close (only owners/accountants post) and partial unlock, both set by the server
do $$ begin
  perform set_config('request.jwt.claims', '', true);
  update workspaces set data = data || '{"softLockDate":"2026-02-28","lockException":{"fromDate":"2026-01-10","toDate":"2026-01-20"}}'::jsonb where id = 'ws1';
end $$;
select pg_temp.expect_denied('browser cannot post into a soft-closed month', 'u-book',
  $$insert into invoices(id,data) values ('inv-soft-b', '{"workspaceId":"ws1","date":"2026-02-10","status":"draft","amountCents":100}')$$);
select pg_temp.expect_denied('accountant cannot bypass the invoice command in a soft-closed month', 'u-acct',
  $$insert into invoices(id,data) values ('inv-soft-a', '{"workspaceId":"ws1","date":"2026-02-10","status":"draft","amountCents":100}')$$);
select pg_temp.expect_denied('browser cannot use the partial unlock to write directly', 'u-book',
  $$insert into invoices(id,data) values ('inv-unl', '{"workspaceId":"ws1","date":"2026-01-15","status":"draft","amountCents":100}')$$);
select pg_temp.expect_denied('browser cannot write outside the partial unlock', 'u-book',
  $$insert into invoices(id,data) values ('inv-unl2', '{"workspaceId":"ws1","date":"2026-01-25","status":"draft","amountCents":100}')$$);
select pg_temp.expect_denied('owner removes the partial unlock from the browser', 'u-owner',
  $$select lf_update('workspaces','ws1','{}'::jsonb,'{lockException}')$$);
select pg_temp.expect_denied('browser writes a close record', 'u-owner',
  $$insert into periods(id,data) values ('ws1_2026-01', '{"workspaceId":"ws1","periodId":"2026-01","status":"closed"}')$$);
do $$ begin
  perform set_config('request.jwt.claims', '', true);
  delete from invoices where id in ('inv-lock-3', 'inv-soft-a', 'inv-unl');
  update workspaces set data = data - 'softLockDate' - 'lockException' where id = 'ws1';
end $$;

-- workspace billing fields can't be changed by users
select pg_temp.expect_denied('owner changes plan', 'u-owner',
  $$select lf_update('workspaces','ws1','{"plan":"enterprise"}'::jsonb)$$);

-- workspace settings owners/accountants save (time zone, fiscal year, CSV maps) vs server-only fields
select pg_temp.expect_server_only_write('owner saves time zone and fiscal year', 'u-owner',
  $$select lf_update('workspaces','ws1','{"timezone":"America/New_York","fiscalYearStartMonth":4,"fiscalYearStartDay":1}'::jsonb)$$);
select pg_temp.expect_server_only_write('accountant saves CSV column maps', 'u-acct',
  $$select lf_update('workspaces','ws1','{"importColumnMaps":{"bank-1":{"date":"Posted"}}}'::jsonb)$$);
select pg_temp.expect_denied('bookkeeper changes workspace settings', 'u-book',
  $$select lf_update('workspaces','ws1','{"timezone":"UTC"}'::jsonb)$$);
select pg_temp.expect_denied('owner sets a server-only field', 'u-owner',
  $$select lf_update('workspaces','ws1','{"creditCostMultiplier":0}'::jsonb)$$);
select pg_temp.expect_denied('create a workspace with a server-only field', 'u-out',
  $$insert into workspaces(id,data) values ('ws-z', '{"uid":"u-out","name":"Z","creditCostMultiplier":0}')$$);
do $$ begin
  -- the server marks a workspace for deletion; the owner can still save settings afterwards
  perform set_config('request.jwt.claims', '', true);
  update workspaces set data = data || '{"scheduledPurgeAt":"2026-12-31"}'::jsonb where id = 'ws1';
end $$;
select pg_temp.expect_server_only_write('owner saves settings on a workspace with server-only fields', 'u-owner',
  $$select lf_update('workspaces','ws1','{"timezone":"Europe/London"}'::jsonb)$$);
select pg_temp.expect_denied('owner clears a server-only field', 'u-owner',
  $$select lf_update('workspaces','ws1','{}'::jsonb,'{scheduledPurgeAt}')$$);

-- allowed fields
select pg_temp.expect_denied('customer with an unknown field', 'u-book',
  $$insert into customers(id,data) values ('c1', '{"workspaceId":"ws1","name":"A","hack":1}')$$);
select pg_temp.expect_server_only_write('customer', 'u-book',
  $$insert into customers(id,data) values ('c2', '{"workspaceId":"ws1","name":"A"}')$$);
select pg_temp.expect_server_only_write('customer form (with status)', 'u-book',
  $$insert into customers(id,data) values ('c3', '{"workspaceId":"ws1","name":"B","email":"b@x.test","phone":"1","status":"active","balanceCents":0,"uid":"u-book","createdAt":"2026-05-01"}')$$);
select pg_temp.expect_server_only_write('customer with people, tags, currency, address and notes (Y-21 Y-22 Y-24 Y-25)', 'u-book',
  $$insert into customers(id,data) values ('c4', '{"workspaceId":"ws1","name":"C","currency":"EUR","tags":["vip"],"address":"1 Main St","contacts":[{"name":"Dana","email":"d@x.test"}],"noteLog":[{"id":"n1","text":"Called","at":"2026-10-03T09:00:00Z"}]}')$$);
select pg_temp.expect_server_only_write('template account with a role (FX rounding)', 'u-acct',
  $$insert into "chartAccounts"(id,data) values ('a-fx', '{"workspaceId":"ws1","name":"FX Rounding","type":"expense","category":"Rounding Differences","subtype":"rounding","role":"fx_rounding","code":"8999"}')$$);

-- stock quantities change only through the server (L-173)
select pg_temp.expect_server_only_write('item with a name and cost', 'u-book',
  $$insert into inventory(id,data) values ('i1', '{"workspaceId":"ws1","name":"Widget","sku":"W1","unitCostCents":400,"quantityAtHand":0}')$$);
select pg_temp.expect_server_only_write('edit an item''s price', 'u-book',
  $$select lf_update('inventory','i1','{"unitPriceCents":900}'::jsonb)$$);
select pg_temp.expect_denied('change an item''s quantity in the browser', 'u-book',
  $$select lf_update('inventory','i1','{"quantityAtHand":50}'::jsonb)$$);

-- the cost of stock on hand changes only through the server's revaluation (ISS-130)
select pg_temp.expect_server_only_write('set the cost of an item with nothing on hand (a template)', 'u-book',
  $$select lf_update('inventory','i1','{"unitCostCents":450}'::jsonb)$$);
-- the server (not a browser role) puts stock on hand, as Adjust stock does
do $$ begin
  perform set_config('request.jwt.claims', '', true);
  update inventory set data = data || '{"quantityAtHand":10}'::jsonb where id = 'i1';
end $$;
select pg_temp.expect_denied('change the cost of stock on hand in the browser', 'u-book',
  $$select lf_update('inventory','i1','{"unitCostCents":1200}'::jsonb)$$);
select pg_temp.expect_denied('owner cannot either: only the revaluation changes it', 'u-owner',
  $$select lf_update('inventory','i1','{"unitCostCents":1200}'::jsonb)$$);
select pg_temp.expect_server_only_write('rename the stocked item (the cost is untouched)', 'u-book',
  $$select lf_update('inventory','i1','{"name":"Widget L"}'::jsonb)$$);
-- #259 review: stock below zero has no value on the books, so its cost stays editable
do $$ begin
  perform set_config('request.jwt.claims', '', true);
  update inventory set data = data || '{"quantityAtHand":-2}'::jsonb where id = 'i1';
end $$;
select pg_temp.expect_server_only_write('set the cost of an item sold below zero (no value on the books)', 'u-book',
  $$select lf_update('inventory','i1','{"unitCostCents":1250}'::jsonb)$$);

-- Invoice creation, edits and approval decisions all use the server command pipeline (BE-04, L-191).
do $$ begin
  perform set_config('request.jwt.claims', '', true);
  insert into invoices(id,data) values ('inv-appr', '{"workspaceId":"ws1","customerId":"c2","amountCents":150000,"status":"pending","date":"2026-10-05","approval":{"state":"awaiting","thresholdCents":100000}}');
end $$;
select pg_temp.expect_denied('bookkeeper cannot approve an invoice directly', 'u-book',
  $$select lf_update('invoices','inv-appr','{"approval":{"state":"approved","thresholdCents":100000}}'::jsonb)$$);
select pg_temp.expect_denied('bookkeeper cannot create an invoice already approved directly', 'u-book',
  $$insert into invoices(id,data) values ('inv-appr2', '{"workspaceId":"ws1","customerId":"c2","amountCents":150000,"status":"pending","date":"2026-10-05","approval":{"state":"approved","thresholdCents":100000}}')$$);
select pg_temp.expect_denied('bookkeeper cannot edit the invoice directly', 'u-book',
  $$select lf_update('invoices','inv-appr','{"notes":"PO 77"}'::jsonb)$$);
select pg_temp.expect_denied('accountant approval also uses the server command', 'u-acct',
  $$select lf_update('invoices','inv-appr','{"approval":{"state":"approved","thresholdCents":100000}}'::jsonb)$$);

-- imported records (server-created with importBatchId) stay editable; the batch id is fixed
do $$ begin
  perform set_config('request.jwt.claims', '', true);
  insert into customers(id,data) values ('c-imp', '{"workspaceId":"ws1","name":"Imported","importBatchId":"imp_0123456789abcdef"}');
end $$;
select pg_temp.expect_server_only_write('edit an imported customer', 'u-book',
  $$select lf_update('customers','c-imp','{"phone":"555"}'::jsonb)$$);
select pg_temp.expect_denied('change an import batch id', 'u-book',
  $$select lf_update('customers','c-imp','{"importBatchId":"imp_ffffffffffffffff"}'::jsonb)$$);

-- chart of accounts
select pg_temp.expect_denied('bookkeeper adds an account', 'u-book',
  $$insert into "chartAccounts"(id,data) values ('a1', '{"workspaceId":"ws1","name":"Cash","type":"asset"}')$$);
select pg_temp.expect_server_only_write('accountant adds a system account', 'u-acct',
  $$insert into "chartAccounts"(id,data) values ('a2', '{"workspaceId":"ws1","name":"Cash","type":"asset","code":"1000","isSystem":true}')$$);
select pg_temp.expect_denied('change a system account code', 'u-acct',
  $$select lf_update('chartAccounts','a2','{"code":"9999"}'::jsonb)$$);
select pg_temp.expect_denied('delete a system account', 'u-acct', $$select lf_delete('chartAccounts','a2')$$);

-- server-only tables
select pg_temp.expect_denied('browser writes a bank line', 'u-owner',
  $$insert into "bankLines"(id,data) values ('b1', '{"workspaceId":"ws1"}')$$);
select pg_temp.expect_denied('browser reads idempotency keys', 'u-owner',
  $$do $d$ begin if (select count(*) from "idempotencyKeys") >= 0 then null; end if; end $d$;
    insert into "idempotencyKeys"(id,data) values ('k1','{}')$$);

-- audit logs: append-only, identity must match
select pg_temp.expect_denied('audit log with a spoofed uid', 'u-book',
  $$insert into "auditLogs"(id,data) values ('l1', '{"workspaceId":"ws1","uid":"u-owner","action":"X"}')$$);
select pg_temp.expect_server_only_write('audit log as yourself', 'u-book',
  $$insert into "auditLogs"(id,data) values ('l2', '{"workspaceId":"ws1","uid":"u-book","email":"u-book@test.local","action":"X","timestamp":"2026-01-01T00:00:00Z"}')$$);
select pg_temp.expect_server_only_write('viewer logs a sign-in', 'u-view',
  $$insert into "auditLogs"(id,data) values ('l3', '{"workspaceId":"ws1","uid":"u-view","action":"USER_LOGIN"}')$$);
select pg_temp.expect_denied('viewer logs another action', 'u-view',
  $$insert into "auditLogs"(id,data) values ('l4', '{"workspaceId":"ws1","uid":"u-view","action":"DELETE_ALL"}')$$);
select pg_temp.expect_count('bookkeeper reads workspace audit rows', 'u-book', $$select count(*) from "auditLogs" where id = 'l2'$$, 1);
select pg_temp.expect_count('viewer cannot read workspace audit rows', 'u-view', $$select count(*) from "auditLogs" where id = 'l2'$$, 0);
select pg_temp.expect_denied('edit an audit log', 'u-owner', $$select lf_update('auditLogs','l2','{"action":"Y"}'::jsonb)$$);
select pg_temp.expect_denied('delete an audit log', 'u-owner', $$select lf_delete('auditLogs','l2')$$);

-- user profiles
select pg_temp.expect_denied('make yourself a platform admin', 'u-out',
  $$insert into users(id,data) values ('u-out', '{"uid":"u-out","email":"u-out@test.local","role":"admin"}')$$);
select pg_temp.expect_server_only_write('create your own profile', 'u-out',
  $$insert into users(id,data) values ('u-out', '{"uid":"u-out","email":"u-out@test.local","role":"client"}')$$);
select pg_temp.expect_count('read another user profile', 'u-book', $$select count(*) from users where id='u-out'$$, 0);

-- write helpers keep Firestore semantics
select pg_temp.expect_server_only_write('update with a dotted path', 'u-book',
  $$select lf_update('customers','c2','{"address.city":"Paris","name":"B"}'::jsonb)$$);
select pg_temp.expect_value('dotted path result', $$select data::text from customers where id='c2'$$,
  '{"name": "B", "address": {"city": "Paris"}, "workspaceId": "ws1"}');
select pg_temp.expect_denied('update a missing document', 'u-book',
  $$select lf_update('customers','nope','{"name":"x"}'::jsonb)$$);
select pg_temp.expect_server_only_write('set with merge', 'u-book',
  $$select lf_set('customers','c2','{"address":{"zip":"75001"}}'::jsonb, true)$$);
select pg_temp.expect_value('merge result', $$select data::text from customers where id='c2'$$,
  '{"name": "B", "address": {"zip": "75001", "city": "Paris"}, "workspaceId": "ws1"}');
select pg_temp.expect_server_only_write('unset a field', 'u-book', $$select lf_update('customers','c2','{}'::jsonb, '{address.city}')$$);
select pg_temp.expect_value('unset result', $$select data::text from customers where id='c2'$$,
  '{"name": "B", "address": {"zip": "75001"}, "workspaceId": "ws1"}');
select pg_temp.expect_denied('browser increments invoice settlement field (C-1)', 'u-owner',
  $$select lf_update('invoices','inv1','{}'::jsonb,'{}','{"amountPaidCents":250}'::jsonb)$$);
select pg_temp.expect_denied('browser inserts paid invoice without ledger entry (C-1)', 'u-owner',
  $$insert into invoices(id,data) values ('inv-paid-spoof', '{"workspaceId":"ws1","status":"paid","date":"2026-03-01","amountCents":1000}')$$);
select pg_temp.expect_server_only_write('increment twice on operational budget field', 'u-owner',
  $$insert into projects(id,data) values ('proj-inc', '{"workspaceId":"ws1","name":"Bridge","budgetCents":0}');
    select lf_update('projects','proj-inc','{}'::jsonb,'{}','{"budgetCents":250}'::jsonb);
    select lf_update('projects','proj-inc','{}'::jsonb,'{}','{"budgetCents":250}'::jsonb)$$);
select pg_temp.expect_value('increment result', $$select data->>'budgetCents' from projects where id='proj-inc'$$, '500');
-- Keep the array-union fixture separate: ws1's original role-only roster is also used by the
-- table-driven viewer checks below, and an explicit members array is authoritative.
do $$ begin
  perform set_config('request.jwt.claims', '', true);
  insert into workspaces(id,data) values ('ws-array', '{"uid":"u-owner","name":"Array fixture"}');
end $$;
select pg_temp.expect_server_only_write('array union then remove', 'u-owner',
  $$select lf_update('workspaces','ws-array','{}'::jsonb,'{}','{}'::jsonb,'{"members":["u-a","u-b"]}'::jsonb);
    select lf_update('workspaces','ws-array','{}'::jsonb,'{}','{}'::jsonb,'{"members":["u-b","u-c"]}'::jsonb,'{"members":["u-a"]}'::jsonb)$$);
select pg_temp.expect_value('array result', $$select (data->'members')::text from workspaces where id='ws-array'$$, '["u-b", "u-c"]');
select pg_temp.expect_denied('batch with one refused write', 'u-book',
  $$select lf_batch('[{"op":"set","table":"vendors","id":"v1","data":{"workspaceId":"ws1","name":"V"}},{"op":"set","table":"bankLines","id":"b9","data":{"workspaceId":"ws1"}}]'::jsonb)$$);
select pg_temp.expect_value('batch is all-or-nothing', $$select count(*)::text from vendors where id='v1'$$, '0');
select pg_temp.expect_denied('batch on a system table', 'u-book',
  $$select lf_batch('[{"op":"delete","table":"pg_authid","id":"x"}]'::jsonb)$$);

-- ===== Table-driven checks (ported from the Firestore rules suite) =====

create function pg_temp.try_as(uid text, stmt text) returns boolean language plpgsql as $$
begin
  perform pg_temp.as_user(uid);
  begin
    execute stmt;
  exception when others then
    execute 'reset role';
    return false;
  end;
  execute 'reset role';
  return true;
end $$;

create function pg_temp.count_rows(uid text, q text) returns bigint language plpgsql as $$
declare n bigint;
begin
  perform pg_temp.as_user(uid);
  execute q into n;
  execute 'reset role';
  return n;
end $$;

-- Standard workspace records: the server adds them, members still read them, outsiders see nothing.
do $$
declare
  t text;
  doc text;
begin
  foreach t in array array[
    'projects','estimates','inventory','recurring','budgets','fixedAssets','assets',
    'taxRates','dimensionNodes','vendors','customers','rulePatterns','scenarios','loans',
    'employees','partners'
  ] loop
    doc := '{"workspaceId":"ws1"}';
    perform pg_temp.expect_server_only_write(t || ': add a workspace record', 'u-book',
      format('insert into public.%I (id, data) values (%L, %L::jsonb)', t, 'iso-' || t, doc));
    if pg_temp.try_as('u-view', format('insert into public.%I (id, data) values (%L, %L::jsonb)', t, 'iso-v-' || t, doc)) then
      raise exception 'FAIL %: viewer added a document', t;
    end if;
    if pg_temp.try_as('u-out', format('insert into public.%I (id, data) values (%L, %L::jsonb)', t, 'iso-o-' || t, doc)) then
      raise exception 'FAIL %: outsider added a document', t;
    end if;
    if pg_temp.count_rows('u-view', format('select count(*) from public.%I where id = %L', t, 'iso-' || t)) <> (case when t in ('employees', 'vendors') then 0 else 1 end) then
      raise exception 'FAIL %: viewer read policy', t;
    end if;
    if pg_temp.count_rows('u-out', format('select count(*) from public.%I where id = %L', t, 'iso-' || t)) <> 0 then
      raise exception 'FAIL %: outsider can read', t;
    end if;
    if pg_temp.try_as('u-out', format('select lf_update(%L, %L, %L::jsonb)', t, 'iso-' || t, '{"workspaceId":"ws1"}')) then
      raise exception 'FAIL %: outsider updated a document', t;
    end if;
    if pg_temp.try_as('u-view', format('select lf_update(%L, %L, %L::jsonb)', t, 'iso-' || t, '{"workspaceId":"ws1"}')) then
      raise exception 'FAIL %: viewer updated a document', t;
    end if;
  end loop;
end $$;

-- #1029: a view-only member reads the vendor list without bank account numbers, and nobody writes through it.
update public.vendors set data = data || '{"bankDetails":{"accountName":"V","accountNumber":"1234567890"},"metadata":{"taxid":"12-3456789","taxnumber":"99-8877665","accountnumber":"1234567890","bankaccount":"5566778899","nested":{"bic":"COBADEFFXXX","federalTaxId":"12-3456789","tax":{"number":"98-7654321"}}}}' where id = 'iso-vendors';
select pg_temp.expect_count('viewer reads the vendor directory', 'u-view', $$select count(*) from public."vendorDirectory" where id = 'iso-vendors' and data#>>'{bankDetails,accountNumberEnding}' = '7890' and data#>>'{metadata,taxid}' = '••••6789' and data#>>'{metadata,taxnumber}' = '••••7665' and not ((data->'metadata') ? 'accountnumber') and not ((data->'metadata') ? 'bankaccount') and data#>>'{metadata,nested,federalTaxId}' = '••••6789' and data#>>'{metadata,nested,tax,number}' = '••••4321' and data::text not like '%123456%' and data::text not like '%556677%' and data::text not like '%COBADEFF%' and data::text not like '%98-7654%' and data::text not like '%99-8877%'$$, 1);
select pg_temp.expect_count('outsider sees no vendor directory', 'u-out', $$select count(*) from public."vendorDirectory" where id = 'iso-vendors'$$, 0);
select pg_temp.expect_count('bookkeeper reads the full vendor', 'u-book', $$select count(*) from public.vendors where id = 'iso-vendors' and data#>>'{bankDetails,accountNumber}' = '1234567890'$$, 1);
select pg_temp.expect_denied('no writes through the vendor directory', 'u-owner', $$delete from public."vendorDirectory" where id = 'iso-vendors'$$);

-- Employee ownership is the explicit timesheet link, not the row creator's uid.
insert into public.employees (id, data) values
  ('employee-own', '{"workspaceId":"ws1","uid":"u-owner","timeUid":"u-view","salaryCents":123456,"bankAccount":"private"}'),
  ('employee-created', '{"workspaceId":"ws1","uid":"u-view","timeUid":"another","salaryCents":654321}'),
  ('employee-other-book', '{"workspaceId":"ws2","timeUid":"u-view","salaryCents":111111}');
select pg_temp.expect_count('viewer reads only their linked employee', 'u-view', $$select count(*) from public.employees where id='employee-own'$$, 1);
select pg_temp.expect_count('creator is not employee ownership', 'u-view', $$select count(*) from public.employees where id='employee-created'$$, 0);
select pg_temp.expect_count('employee link does not grant another workspace', 'u-view', $$select count(*) from public.employees where id='employee-other-book'$$, 0);
select pg_temp.expect_count('writer reads employee roster', 'u-book', $$select count(*) from public.employees where id in ('employee-own','employee-created')$$, 2);

-- Automation rules are read by workspace members but mutated only by registered commands.
select set_config('request.jwt.claims', '', true);
insert into public."autoRules" (id, data) values
  ('server-rule', '{"workspaceId":"ws1","uid":"u-owner","name":"Server rule","condition":{"descriptionContains":"Paper"},"action":{"targetCategory":"Office"}}');
select pg_temp.expect_count('members read server-owned automation rules', 'u-view', $$select count(*) from public."autoRules" where id='server-rule'$$, 1);
select pg_temp.expect_count('outsiders do not read automation rules', 'u-out', $$select count(*) from public."autoRules" where id='server-rule'$$, 0);
select pg_temp.expect_denied('a bookkeeper cannot create a rule through lf_set', 'u-book',
  $$select lf_set('autoRules','browser-rule','{"workspaceId":"ws1","name":"Browser"}'::jsonb)$$);
select pg_temp.expect_denied('a bookkeeper cannot update a rule through lf_update', 'u-book',
  $$select lf_update('autoRules','server-rule','{"name":"Changed"}'::jsonb)$$);
select pg_temp.expect_denied('a raw browser INSERT cannot bypass the command', 'u-owner',
  $$insert into public."autoRules" (id, data) values ('raw-browser-rule','{"workspaceId":"ws1","name":"Browser"}')$$);
select pg_temp.expect_denied('a raw browser UPDATE cannot bypass the command', 'u-owner',
  $$update public."autoRules" set data = jsonb_set(data, '{name}', '"Changed"') where id='server-rule'$$);
select pg_temp.expect_denied('a raw browser DELETE cannot bypass the command', 'u-owner',
  $$delete from public."autoRules" where id='server-rule'$$);

-- Server-written ledger and posting-document tables (C-1): members read, no browser role may insert, update or delete.
do $$
declare
  t text;
  doc text;
begin
  foreach t in array array['transactions', 'journalEntries', 'payments', 'reconciliations', 'workspaceShards',
                          'invoices', 'bills', 'creditNotes', 'vendorCredits'] loop
    doc := case when t in ('transactions', 'journalEntries')
                then '{"workspaceId":"ws1","date":"2026-02-15","status":"completed","lines":[{"accountId":"a2","amountCents":100},{"accountId":"a-fx","amountCents":-100}]}'
                when t in ('invoices', 'bills', 'creditNotes', 'vendorCredits')
                then '{"workspaceId":"ws1","date":"2026-02-15","status":"draft"}'
                else '{"workspaceId":"ws1"}' end;
    perform set_config('request.jwt.claims', '', true);
    execute format('insert into public.%I (id, data) values (%L, %L::jsonb)', t, 'iso-' || t, doc);
    if pg_temp.try_as('u-owner', format('insert into public.%I (id, data) values (%L, %L::jsonb)', t, 'iso-ow-' || t, doc)) then
      raise exception 'FAIL %: owner inserted directly from browser', t;
    end if;
    if pg_temp.try_as('u-book', format('insert into public.%I (id, data) values (%L, %L::jsonb)', t, 'iso-bk-' || t, doc)) then
      raise exception 'FAIL %: bookkeeper inserted directly from browser', t;
    end if;
    if pg_temp.count_rows('u-view', format('select count(*) from public.%I where id = %L', t, 'iso-' || t)) <> 1 then
      raise exception 'FAIL %: viewer cannot read server-written row', t;
    end if;
    if pg_temp.count_rows('u-out', format('select count(*) from public.%I where id = %L', t, 'iso-' || t)) <> 0 then
      raise exception 'FAIL %: outsider can read server-written row', t;
    end if;
    if pg_temp.try_as('u-owner', format('select lf_update(%L, %L, %L::jsonb)', t, 'iso-' || t, '{"workspaceId":"ws1"}')) then
      raise exception 'FAIL %: owner updated server-only accounting row from browser', t;
    end if;
    if pg_temp.try_as('u-owner', format('delete from public.%I where id = %L', t, 'iso-' || t)) then
      raise exception 'FAIL %: owner deleted server-only accounting row from browser', t;
    end if;
  end loop;
end $$;

-- AUD-09 / AI #6: every standard write family must reject cross-workspace moves by an authorized writer.
do $audit$
declare
  t text;
begin
  foreach t in array array[
    'projects', 'estimates', 'inventory', 'recurring', 'budgets', 'fixedAssets', 'assets',
    'taxRates', 'dimensionNodes', 'vendors', 'customers', 'rulePatterns', 'scenarios', 'loans',
    'employees', 'partners', 'workspaceShards'
  ] loop
    if pg_temp.try_as('u-book', format('select lf_update(%L, %L, %L::jsonb)', t, 'iso-' || t, '{"workspaceId":"ws2"}')) then
      raise exception 'FAIL %: writer moved an existing record into another workspace', t;
    end if;
    -- A refused call is not enough: prove the durable record still belongs to ws1.
    if pg_temp.count_rows(case when t in ('employees', 'vendors') then 'u-book' else 'u-view' end, format(
      'select count(*) from public.%I where id = %L and data->>''workspaceId'' = %L',
      t, 'iso-' || t, 'ws1')) <> 1 then
      raise exception 'FAIL %: cross-workspace move changed the durable workspaceId', t;
    end if;
  end loop;
end $audit$;

-- Every dated table: nothing is posted into, or moved into, a locked period (ws1 is locked to 2026-01-31).
do $$
declare t text;
begin
  for t in select table_name from public.lf_rules where dated order by 1 loop
    if pg_temp.try_as('u-book', format('insert into public.%I (id, data) values (%L, %L::jsonb)', t, 'lock-in-' || t,
        '{"workspaceId":"ws1","date":"2026-01-15","status":"draft"}')) then
      raise exception 'FAIL %: posted into a locked period', t;
    end if;
    if not pg_temp.try_as('u-book', format('insert into public.%I (id, data) values (%L, %L::jsonb)', t, 'lock-out-' || t,
        '{"workspaceId":"ws1","date":"2026-02-15","status":"draft"}')) then
      raise exception 'FAIL %: could not post into an open period', t;
    end if;
    if pg_temp.try_as('u-book', format('select lf_update(%L, %L, %L::jsonb)', t, 'lock-out-' || t, '{"date":"2026-01-10"}')) then
      raise exception 'FAIL %: moved a document into a locked period', t;
    end if;
  end loop;
end $$;

-- Every financial document table: only drafts can be deleted (void instead).
do $$
declare
  t text;
  st text;
begin
  for t in select table_name from public.lf_rules where delete_draft_only order by 1 loop
    foreach st in array array['sent', 'posted', 'paid', 'void'] loop
      perform set_config('request.jwt.claims', '', true);
      execute format('insert into public.%I (id, data) values (%L, %L::jsonb)', t, 'del-' || st || '-' || t,
        json_build_object('workspaceId', 'ws1', 'date', '2026-02-20', 'status', st)::text);
      if pg_temp.try_as('u-owner', format('select lf_delete(%L, %L)', t, 'del-' || st || '-' || t)) then
        raise exception 'FAIL %: deleted a % document', t, st;
      end if;
    end loop;
    if not pg_temp.try_as('u-owner', format('select lf_delete(%L, %L)', t, 'lock-out-' || t)) then
      raise exception 'FAIL %: could not delete a draft', t;
    end if;
  end loop;
end $$;

-- Server-only tables: no browser reads or writes at all.
do $$
declare t text;
begin
  foreach t in array array['stripeProcessedEvents','idempotencyKeys','external_api_cache','jobRuns',
                           'emailEvents','numberingSeries','members','banks','admins','platformGrants',
                           'adminInvitations','platformStaffRoles','adminNotes','testerFeedback','testerEnvironmentResets','dataRightsRequests',
                           'publicFreeInvoices','sellerBillingRuns'] loop
    perform set_config('request.jwt.claims', '', true);
    -- publicFreeInvoices ids have a strict pfi_<24 hex> shape; the other server-only tables take any text.
    execute format('insert into public.%I (id, data) values (%L, %L::jsonb)', t,
      case when t = 'publicFreeInvoices' then 'pfi_aaaaaaaaaaaaaaaaaaaaaaaa' else 'srv-' || t end,
      '{"workspaceId":"ws1","uid":"u-owner"}');
    if pg_temp.count_rows('u-owner', format('select count(*) from public.%I', t)) <> 0 then
      raise exception 'FAIL %: a browser user can read a server-only table', t;
    end if;
    if pg_temp.try_as('u-owner', format('insert into public.%I (id, data) values (%L, %L::jsonb)', t, 'cli-' || t, '{"workspaceId":"ws1"}')) then
      raise exception 'FAIL %: a browser user can write a server-only table', t;
    end if;
  end loop;
end $$;

-- Section D private queue and run progress: server-only, no browser read or write at all.
select pg_temp.expect_denied('owner reads backgroundJobs', 'u-owner', $$select count(*) from public."backgroundJobs"$$);
select pg_temp.expect_denied('owner writes backgroundJobs', 'u-owner', $$insert into public."backgroundJobs" (id, data) values ('bj-browser', '{"workspaceId":"ws1","kind":"evidence.prepare_bills"}')$$);
select pg_temp.expect_denied('owner reads agentRuns', 'u-owner', $$select count(*) from public."agentRuns"$$);
select pg_temp.expect_denied('owner writes agentRuns', 'u-owner', $$insert into public."agentRuns" (id, data) values ('ar-browser', '{"workspaceId":"ws1","status":"queued"}')$$);
select pg_temp.expect_denied('owner reads agentClients', 'u-owner', $$select count(*) from public."agentClients"$$);
select pg_temp.expect_denied('owner writes agentClients', 'u-owner', $$insert into public."agentClients" (id, data) values ('ac-browser', '{"workspaceId":"ws1","clientId":"probe","status":"active"}')$$);
select pg_temp.expect_denied('owner reads agentGrants', 'u-owner', $$select count(*) from public."agentGrants"$$);
select pg_temp.expect_denied('owner writes agentGrants', 'u-owner', $$insert into public."agentGrants" (id, data) values ('ag-browser', '{"workspaceId":"ws1","clientId":"probe","status":"active"}')$$);
select pg_temp.expect_denied('owner reads connectAiEvents', 'u-owner', $$select count(*) from public."connectAiEvents"$$);
select pg_temp.expect_denied('owner writes connectAiEvents', 'u-owner', $$insert into public."connectAiEvents" (id, data) values ('cae-browser', '{"workspaceId":"ws1","stage":"seen","personKey":"probe"}')$$);
-- TB-18: the draft counters of a set of books are the server's own; a browser neither reads nor changes them.
select pg_temp.expect_denied('owner reads agentDraftUsage', 'u-owner', $$select count(*) from public."agentDraftUsage"$$);
select pg_temp.expect_denied('owner writes agentDraftUsage', 'u-owner', $$insert into public."agentDraftUsage" (id, data) values ('ws1', '{"workspaceId":"ws1","dayCount":0}')$$);
select pg_temp.expect_denied('owner reads agentEvidence', 'u-owner', $$select count(*) from public."agentEvidence"$$);
select pg_temp.expect_denied('owner writes agentEvidence', 'u-owner', $$insert into public."agentEvidence" (id, data) values ('ae-browser', '{"workspaceId":"ws1","grantId":"g","status":"submitted"}')$$);

-- loginAudits (F-09c): server writes only; each user can read only their own sign-in history.
select set_config('request.jwt.claims', '', true);
insert into "loginAudits" (id, data) values ('la-owner', '{"uid":"u-owner","event":"login_succeeded","timestamp":"2026-10-01T00:00:00Z"}');
select pg_temp.expect_count('owner reads own loginAudits', 'u-owner', $$select count(*) from "loginAudits"$$, 1);
select pg_temp.expect_count('another member cannot read owner loginAudits', 'u-book', $$select count(*) from "loginAudits"$$, 0);
select pg_temp.expect_denied('owner cannot insert loginAudits from browser', 'u-owner',
  $$insert into "loginAudits"(id,data) values ('la-fake', '{"uid":"u-owner","event":"login_succeeded"}')$$);
select pg_temp.expect_denied('owner cannot delete loginAudits from browser', 'u-owner',
  $$delete from "loginAudits" where id = 'la-owner'$$);

-- Platform admin comes from the CURRENT directory (the admin index the server writes, or the
-- profile role) — never from an email address, and never from the admin bit of an already-issued
-- JWT: a demotion drops the index while old tokens keep their claims (#1335 review P1).
do $$
declare n bigint;
begin
  perform set_config('request.jwt.claims',
    json_build_object('role', 'authenticated', 'sub', 'u-evil', 'email', 'admin@ledgerflow.app')::text, true);
  execute 'set local role authenticated';
  select count(*) into n from workspaces where id = 'ws1';
  execute 'reset role';
  if n <> 0 then raise exception 'FAIL an admin-looking email reads other workspaces'; end if;

  -- server context for the directory write (the browser guard keys off lf_is_client)
  perform set_config('request.jwt.claims', '', true);
  -- AI#1 regression (separate from the suspension tests): an admin JWT ISSUED BEFORE the
  -- demotion — claims still carry app_metadata.admin — must lose the cross-workspace bypass
  -- the moment the directory drops the index, because lf_is_platform_admin reads current
  -- directory state (20261211030000), never the token.
  insert into admins(id, data) values ('u-admin', '{"isAdmin":true}'::jsonb)
    on conflict (id) do update set data = excluded.data;
  perform set_config('request.jwt.claims',
    json_build_object('role', 'authenticated', 'sub', 'u-admin', 'app_metadata', json_build_object('admin', true))::text, true);
  execute 'set local role authenticated';
  select count(*) into n from workspaces where id = 'ws1';
  execute 'reset role';
  if n <> 1 then raise exception 'FAIL a platform admin cannot read workspaces'; end if;

  -- demotion: the directory drops the index, the signed-in token's claims stay admin
  perform set_config('request.jwt.claims', '', true);
  delete from admins where id = 'u-admin';
  perform set_config('request.jwt.claims',
    json_build_object('role', 'authenticated', 'sub', 'u-admin', 'app_metadata', json_build_object('admin', true))::text, true);
  execute 'set local role authenticated';
  select count(*) into n from workspaces where id = 'ws1';
  execute 'reset role';
  if n <> 0 then raise exception 'FAIL a demoted admin kept the bypass on an old token'; end if;
end $$;

-- Profiles and balances the browser may not change
select pg_temp.expect_denied('change your own role', 'u-out', $$select lf_update('users','u-out','{"role":"admin"}'::jsonb)$$);
select pg_temp.expect_denied('profile with someone else''s email', 'u-new',
  $$insert into users(id,data) values ('u-new', '{"uid":"u-new","email":"other@test.local","role":"client"}')$$);
select pg_temp.expect_denied('change an account balance', 'u-acct', $$select lf_update('chartAccounts','a2','{"balanceCents":999}'::jsonb)$$);
select pg_temp.expect_denied('change an opening balance', 'u-acct', $$select lf_update('chartAccounts','a2','{"openingBalanceCents":5}'::jsonb)$$);
select pg_temp.expect_denied('create an account with a nonzero balance from browser (C-1)', 'u-acct',
  $$insert into "chartAccounts"(id,data) values ('a-nonzero', '{"workspaceId":"ws1","name":"Bad","type":"asset","balanceCents":500}')$$);
select pg_temp.expect_denied('create an account with a nonzero opening balance from browser (C-1)', 'u-acct',
  $$insert into "chartAccounts"(id,data) values ('a-nonzero-ob', '{"workspaceId":"ws1","name":"Bad","type":"asset","openingBalanceCents":500}')$$);
select set_config('request.jwt.claims', '', true);
insert into workspaces(id,data) values ('ws-open', '{"uid":"u-out","name":"Open"}');
select pg_temp.expect_denied('browser cannot bypass the document command when no period is locked', 'u-out',
  $$insert into invoices(id,data) values ('inv-open', '{"workspaceId":"ws-open","date":"2020-01-01","status":"draft","amountCents":100}')$$);

-- M-5: database-level double-entry & chartAccounts FK integrity on transactions (even for server writes)
do $$
declare refused boolean := false;
begin
  perform set_config('request.jwt.claims', '', true);
  begin
    insert into transactions (id, data) values ('tx-unbal', '{"workspaceId":"ws1","date":"2026-03-01","status":"completed","lines":[{"accountId":"a2","amountCents":100},{"accountId":"a-fx","amountCents":-50}]}');
  exception when others then refused := true;
  end;
  if not refused then raise exception 'FAIL M-5: unbalanced server transaction succeeded'; end if;

  refused := false;
  begin
    insert into transactions (id, data) values ('tx-bad-acct', '{"workspaceId":"ws1","date":"2026-03-01","status":"completed","lines":[{"accountId":"a2","amountCents":100},{"accountId":"no-such-acct","amountCents":-100}]}');
  exception when others then refused := true;
  end;
  if not refused then raise exception 'FAIL M-5: transaction with unknown chartAccount succeeded'; end if;
end $$;

-- Support tickets and messages
select pg_temp.expect_server_only_write('member opens a ticket', 'u-view',
  $$insert into "supportTickets"(id,data) values ('t1', '{"workspaceId":"ws1","uid":"u-view","subject":"Help","status":"open","createdAt":"2026-02-01"}')$$);
select pg_temp.expect_denied('open a ticket for someone else', 'u-view',
  $$insert into "supportTickets"(id,data) values ('t2', '{"workspaceId":"ws1","uid":"u-book","subject":"Help","status":"open"}')$$);
select pg_temp.expect_denied('outsider opens a ticket in ws1', 'u-out',
  $$insert into "supportTickets"(id,data) values ('t3', '{"workspaceId":"ws1","uid":"u-out","subject":"Help","status":"open"}')$$);
select pg_temp.expect_count('outsider reads ws1 tickets', 'u-out', $$select count(*) from "supportTickets" where workspace_id = 'ws1'$$, 0);
select pg_temp.expect_server_only_write('user closes their ticket', 'u-view', $$select lf_update('supportTickets','t1','{"status":"closed"}'::jsonb)$$);
select pg_temp.expect_denied('user reopens a ticket', 'u-view', $$select lf_update('supportTickets','t1','{"status":"open"}'::jsonb)$$);
select pg_temp.expect_server_only_write('member posts a message', 'u-view',
  $$insert into "supportMessages"(id,data) values ('m1', '{"ticketId":"t1","workspaceId":"ws1","authorUid":"u-view","authorRole":"user","body":"Hi"}')$$);
select pg_temp.expect_denied('member poses as support staff', 'u-view',
  $$insert into "supportMessages"(id,data) values ('m2', '{"ticketId":"t1","workspaceId":"ws1","authorUid":"u-view","authorRole":"admin","body":"Hi"}')$$);
select pg_temp.expect_denied('edit a message', 'u-view', $$select lf_update('supportMessages','m1','{"body":"changed"}'::jsonb)$$);
-- #913: only the author, owners/accountants (triage) and platform admins read a ticket and its thread
select set_config('request.jwt.claims', '', true);
insert into "supportMessages"(id,data) values ('m3', '{"ticketId":"t1","workspaceId":"ws1","authorUid":"u-staff","authorRole":"admin","body":"We are on it"}');
select pg_temp.expect_count('author reads their ticket', 'u-view', $$select count(*) from "supportTickets" where id = 't1'$$, 1);
select pg_temp.expect_count('author reads support staff replies on their ticket', 'u-view', $$select count(*) from "supportMessages" where id = 'm3'$$, 1);
select pg_temp.expect_count('owner triages the ticket', 'u-owner', $$select count(*) from "supportTickets" where id = 't1'$$, 1);
select pg_temp.expect_count('accountant triages the ticket', 'u-acct', $$select count(*) from "supportMessages" where data->>'ticketId' = 't1'$$, 2);
select pg_temp.expect_count('bookkeeper cannot read someone else''s ticket', 'u-book', $$select count(*) from "supportTickets" where id = 't1'$$, 0);
select pg_temp.expect_count('bookkeeper cannot read someone else''s thread', 'u-book', $$select count(*) from "supportMessages" where data->>'ticketId' = 't1'$$, 0);
-- #916: no member closes someone else's ticket from the browser
select pg_temp.expect_denied('bookkeeper closes someone else''s ticket', 'u-book', $$select lf_update('supportTickets','t1','{"status":"closed"}'::jsonb)$$);

-- filed tax returns: written only by the server; members read; nobody changes them from the browser
select set_config('request.jwt.claims', '', true);
insert into "taxReturns" (id, data) values ('tr1', '{"workspaceId":"ws1","startDate":"2026-07-01","endDate":"2026-09-30","boxes":[]}');
select pg_temp.expect_count('viewer reads filed returns', 'u-view', $$select count(*) from "taxReturns"$$, 1);
select pg_temp.expect_count('outsider reads filed returns', 'u-out', $$select count(*) from "taxReturns"$$, 0);
select pg_temp.expect_denied('owner changes a filed return', 'u-owner', $$select lf_update('taxReturns','tr1','{"boxes":[{"key":"1","cents":0}]}'::jsonb)$$);
select pg_temp.expect_denied('owner files a return from the browser', 'u-owner',
  $$insert into "taxReturns"(id,data) values ('tr2', '{"workspaceId":"ws1","startDate":"2026-01-01","endDate":"2026-03-31"}')$$);

-- recovery codes (L-85): server only; nobody reads or writes them from the browser, not even their owner
select set_config('request.jwt.claims', '', true);
insert into "recoveryCodes" (id, data) values ('u-owner', '{"uid":"u-owner","codes":[]}');
select pg_temp.expect_denied('owner reads their recovery codes', 'u-owner', $$select count(*) from "recoveryCodes"$$);
select pg_temp.expect_denied('owner writes recovery codes', 'u-owner', $$select lf_set('recoveryCodes','u-owner','{"uid":"u-owner","codes":[]}'::jsonb)$$);

-- questions about entries (BD-07): written only by the server; members read; nobody writes them from the browser
select set_config('request.jwt.claims', '', true);
insert into "clientQueries" (id, data) values ('cq1', '{"workspaceId":"ws1","transactionId":"t1","status":"open","messages":[]}');
select pg_temp.expect_count('viewer reads questions', 'u-view', $$select count(*) from "clientQueries"$$, 1);
select pg_temp.expect_count('outsider reads questions', 'u-out', $$select count(*) from "clientQueries"$$, 0);
select pg_temp.expect_denied('owner answers from the browser', 'u-owner', $$select lf_update('clientQueries','cq1','{"status":"answered"}'::jsonb)$$);
select pg_temp.expect_denied('bookkeeper asks from the browser', 'u-book',
  $$insert into "clientQueries"(id,data) values ('cq2', '{"workspaceId":"ws1","transactionId":"t1","status":"open"}')$$);

-- stock moves (W-02): the history of each item's quantity, written only by the server with the change; members read
select set_config('request.jwt.claims', '', true);
insert into "stockMoves" (id, data) values ('sm1', '{"workspaceId":"ws1","itemId":"i1","kind":"sale","quantity":-2,"quantityBefore":5,"quantityAfter":3,"seq":"1"}');
select pg_temp.expect_count('viewer reads the stock history', 'u-view', $$select count(*) from "stockMoves"$$, 1);
select pg_temp.expect_count('outsider reads no stock history', 'u-out', $$select count(*) from "stockMoves"$$, 0);
select pg_temp.expect_denied('owner rewrites the stock history from the browser', 'u-owner', $$select lf_update('stockMoves','sm1','{"quantityAfter":30}'::jsonb)$$);
select pg_temp.expect_denied('bookkeeper adds a stock move from the browser', 'u-book',
  $$insert into "stockMoves"(id,data) values ('sm2', '{"workspaceId":"ws1","itemId":"i1","kind":"adjustment","quantity":5}')$$);

-- pay runs (U-02, U-10): posted, approved and undone only by the server; members read
select set_config('request.jwt.claims', '', true);
insert into "payRuns" (id, data) values ('pr1', '{"workspaceId":"ws1","date":"2026-02-15","status":"awaiting_approval"}');
select pg_temp.expect_count('viewer cannot read pay runs', 'u-view', $$select count(*) from "payRuns"$$, 0);
select pg_temp.expect_count('writer can read pay runs', 'u-book', $$select count(*) from "payRuns"$$, 1);
select pg_temp.expect_count('outsider reads pay runs', 'u-out', $$select count(*) from "payRuns"$$, 0);
select pg_temp.expect_denied('owner approves a pay run from the browser', 'u-owner', $stmt$select lf_update('payRuns','pr1','{"status":"processed"}'::jsonb)$stmt$);
select pg_temp.expect_denied('owner cannot move a pay run to another workspace', 'u-owner',
  $stmt$select lf_update('payRuns','pr1','{"workspaceId":"ws2"}'::jsonb)$stmt$);
select pg_temp.expect_value('refused pay-run move leaves workspace unchanged',
  $q$select data->>'workspaceId' from "payRuns" where id = 'pr1'$q$, 'ws1');
select pg_temp.expect_denied('bookkeeper adds a pay run from the browser', 'u-book',
  $$insert into "payRuns"(id,data) values ('pr2', '{"workspaceId":"ws1","date":"2026-02-15","status":"processed"}')$$);
select pg_temp.expect_denied('owner deletes a pay run from the browser', 'u-owner', $$delete from "payRuns" where id = 'pr1'$$);

-- S-01 rate-limit counters: server only — no member reads, writes or deletes them from the browser
insert into "rateLimitEntries" (id, data) values ('rl_t1', '{"keyHash":"t1","count":1,"windowStart":0,"workspaceId":"ws1"}');
select pg_temp.expect_denied('owner reads rate-limit counters', 'u-owner', $$select count(*) from "rateLimitEntries"$$);
select pg_temp.expect_denied('owner resets a rate-limit counter', 'u-owner', $$select lf_update('rateLimitEntries','rl_t1','{"count":0}'::jsonb)$$);
select pg_temp.expect_denied('owner writes a rate-limit counter', 'u-owner', $$select lf_set('rateLimitEntries','rl_t2','{"keyHash":"t2","count":0,"windowStart":0,"workspaceId":"ws1"}'::jsonb)$$);
select pg_temp.expect_denied('owner deletes a rate-limit counter', 'u-owner', $$delete from "rateLimitEntries" where id = 'rl_t1'$$);

-- purchase orders: members read; writer roles save through the server
select pg_temp.expect_server_only_write('bookkeeper saves a purchase order', 'u-book',
  $stmt$insert into "purchaseOrders"(id,data) values ('po1', '{"workspaceId":"ws1","poNumber":"PO-2026-001","vendorId":"v1","vendorName":"V","status":"approved","items":[],"totalAmountCents":1000,"receipts":[]}')$stmt$);
select pg_temp.expect_denied('bookkeeper cannot move a purchase order to another workspace',
  'u-book', $stmt$select lf_update('purchaseOrders','po1','{"workspaceId":"ws2"}'::jsonb)$stmt$);
select pg_temp.expect_value('refused purchase-order move leaves workspace unchanged',
  $q$select data->>'workspaceId' from "purchaseOrders" where id = 'po1'$q$, 'ws1');
select pg_temp.expect_count('viewer reads purchase orders', 'u-view', $$select count(*) from "purchaseOrders"$$, 1);
select pg_temp.expect_denied('viewer changes a purchase order', 'u-view', $$select lf_update('purchaseOrders','po1','{"status":"cancelled"}'::jsonb)$$);
select pg_temp.expect_count('outsider reads purchase orders', 'u-out', $$select count(*) from "purchaseOrders"$$, 0);
select pg_temp.expect_denied('purchase order with an unknown field', 'u-book',
  $$insert into "purchaseOrders"(id,data) values ('po2', '{"workspaceId":"ws1","poNumber":"PO-2","hacked":true}')$$);
select pg_temp.expect_server_only_write('accountant records goods received and the bill', 'u-acct',
  $$select lf_update('purchaseOrders','po1','{"status":"billed","billId":"b1","receipts":[{"id":"r1"}]}'::jsonb)$$);

-- notifications: the server writes one row per person; each person sees only their own
select set_config('request.jwt.claims', '', true);
insert into notifications (id, data) values
  ('n-view', '{"workspaceId":"ws1","uid":"u-view","kind":"payment.received","title":"Paid","message":"m","read":false}'),
  ('n-book', '{"workspaceId":"ws1","uid":"u-book","kind":"payment.received","title":"Paid","message":"m","read":false}'),
  ('n-out',  '{"workspaceId":"ws1","uid":"u-out","kind":"member.joined","title":"Old","message":"m","read":false}');
select pg_temp.expect_count('a person sees only their own notifications', 'u-view', 'select count(*) from notifications', 1);
select pg_temp.expect_count('the owner does not see others'' notifications', 'u-owner', 'select count(*) from notifications', 0);
select pg_temp.expect_count('someone no longer in the workspace sees nothing', 'u-out', 'select count(*) from notifications', 0);
select pg_temp.expect_server_only_write('mark own notification read', 'u-view',
  $$select lf_update('notifications','n-view','{"read":true,"readAt":"2026-09-28T10:00:00Z"}'::jsonb)$$);
select pg_temp.expect_denied('change the text of a notification', 'u-view',
  $$select lf_update('notifications','n-view','{"title":"Changed"}'::jsonb)$$);
select pg_temp.expect_denied('mark someone else''s notification read', 'u-view',
  $$select lf_update('notifications','n-book','{"read":true}'::jsonb)$$);
select pg_temp.expect_denied('create a notification from the browser', 'u-owner',
  $$insert into notifications(id,data) values ('n-fake', '{"workspaceId":"ws1","uid":"u-view","kind":"payment.received","title":"Fake","message":"m","read":false}')$$);
select pg_temp.expect_server_only_write('delete own notification', 'u-view', $$select lf_delete('notifications','n-view')$$);
select pg_temp.expect_value('someone else''s notification is untouched',
  $$select (data->>'read') from notifications where id = 'n-book'$$, 'false');
select pg_temp.expect_server_only_write('save own notification choices', 'u-view',
  $$insert into users(id,data) values ('u-view', '{"uid":"u-view","email":"u-view@test.local","role":"client"}'); select lf_update('users','u-view','{"notificationPrefs":{"payment.received":false}}'::jsonb)$$);

-- Valid ids also need a server command; neither shape nor ownership grants a write
select pg_temp.expect_server_only_write('valid id of 127 characters', 'u-book',
  format($f$select lf_set('vendors', %L, '{"workspaceId":"ws1","name":"V"}'::jsonb)$f$, repeat('v', 127)));
select pg_temp.expect_denied('browser id of 128 characters', 'u-book',
  format($f$select lf_set('vendors', %L, '{"workspaceId":"ws1","name":"V"}'::jsonb)$f$, repeat('v', 128)));
select pg_temp.expect_denied('browser id with a space', 'u-book',
  $$select lf_set('vendors', 'has space', '{"workspaceId":"ws1","name":"V"}'::jsonb)$$);
select set_config('request.jwt.claims', '', true);  -- back to a server connection
insert into "idempotencyKeys" (id, data) values (repeat('k', 400), '{"workspaceId":"ws1"}');
select pg_temp.expect_value('server id of 400 characters', $$select count(*)::text from "idempotencyKeys" where id = repeat('k', 400)$$, '1');

-- two-step login: a user with a verified authenticator needs a code-verified (aal2) session
select set_config('request.jwt.claims', '', true);
insert into auth.users (id, email) values ('7a0c5c4e-0000-4000-8000-00000000a001', 'mfa@test.local');
insert into auth.mfa_factors (id, user_id, factor_type, status, created_at, updated_at)
  values ('7a0c5c4e-0000-4000-8000-00000000f001', '7a0c5c4e-0000-4000-8000-00000000a001', 'totp', 'verified', now(), now());
insert into workspaces (id, data) values ('ws-mfa', '{"uid":"7a0c5c4e-0000-4000-8000-00000000a001","name":"MFA"}');
create function pg_temp.count_as(uid text, aal text, q text) returns bigint language plpgsql as $$
declare n bigint;
begin
  perform set_config('request.jwt.claims',
    json_build_object('role', 'authenticated', 'sub', uid, 'aal', aal)::text, true);
  execute 'set local role authenticated';
  execute q into n;
  execute 'reset role';
  return n;
end $$;
select pg_temp.expect_value('password-only session sees nothing',
  $$select pg_temp.count_as('7a0c5c4e-0000-4000-8000-00000000a001', 'aal1', 'select count(*) from workspaces')::text$$, '0');
select pg_temp.expect_value('code-verified session sees its workspace',
  $$select pg_temp.count_as('7a0c5c4e-0000-4000-8000-00000000a001', 'aal2', 'select count(*) from workspaces')::text$$, '1');
select pg_temp.expect_count('users without an authenticator are unaffected', 'u-owner', $$select count(*) from workspaces where id = 'ws1'$$, 1);
do $$
declare refused boolean := false;
begin
  perform set_config('request.jwt.claims',
    json_build_object('role', 'authenticated', 'sub', '7a0c5c4e-0000-4000-8000-00000000a001', 'aal', 'aal1')::text, true);
  execute 'set local role authenticated';
  begin
    insert into customers (id, data) values ('c-mfa', '{"workspaceId":"ws-mfa","name":"X"}');
  exception when others then refused := true;
  end;
  execute 'reset role';
  if not refused then raise exception 'FAIL password-only session wrote a document'; end if;
end $$;

-- Y-30: a workspace that requires two-step login: its members without an authenticator see nothing
-- until they set one up (a code-verified session); people in other workspaces are unaffected
select set_config('request.jwt.claims', '', true);
insert into workspaces (id, data) values ('ws-2fa', '{"uid":"u-strict","name":"Strict","requireTwoStep":true,"roles":{"u-strict-book":"bookkeeper"}}');
insert into customers (id, data) values ('c-2fa', '{"workspaceId":"ws-2fa","name":"Kept"}');
select pg_temp.expect_value('a member without two-step login sees nothing',
  $$select pg_temp.count_as('u-strict-book', 'aal1', 'select count(*) from customers')::text$$, '0');
select pg_temp.expect_value('the same member, code-verified, sees the books',
  $$select pg_temp.count_as('u-strict-book', 'aal2', 'select count(*) from customers')::text$$, '1');
select pg_temp.expect_value('the owner too',
  $$select pg_temp.count_as('u-strict', 'aal1', 'select count(*) from workspaces')::text$$, '0');
select pg_temp.expect_count('someone in another workspace is unaffected', 'u-owner', $$select count(*) from workspaces where id = 'ws1'$$, 1);
select pg_temp.expect_denied('a member cannot switch the requirement off from the browser', 'u-strict',
  $$select lf_update('workspaces','ws-2fa','{"requireTwoStep":false}'::jsonb)$$);

-- groups of books (DA-01): each person reads only their own; only the server writes them
select set_config('request.jwt.claims', '', true);
insert into "workspaceGroups" (id, data) values ('grp_owner1', '{"ownerUid":"u-owner","name":"Holding","workspaceIds":["ws1"]}');
select pg_temp.expect_count('the owner reads their group', 'u-owner', $$select count(*) from "workspaceGroups"$$, 1);
select pg_temp.expect_count('a member of the same workspace does not', 'u-view', $$select count(*) from "workspaceGroups"$$, 0);
select pg_temp.expect_count('an outsider does not', 'u-out', $$select count(*) from "workspaceGroups"$$, 0);
select pg_temp.expect_denied('the owner renames it from the browser', 'u-owner', $$select lf_update('workspaceGroups','grp_owner1','{"name":"Mine"}'::jsonb)$$);
select pg_temp.expect_denied('someone adds a group from the browser', 'u-out',
  $$insert into "workspaceGroups"(id,data) values ('grp_out1', '{"ownerUid":"u-out","name":"Theirs","workspaceIds":["ws1"]}')$$);

-- return authorizations (RMAs) are written only by the server (ISS-143)
select pg_temp.expect_server_only_write('a bookkeeper still edits a customer', 'u-book',
  $$select lf_update('customers','c2','{"phone":"555-0101"}'::jsonb)$$);
select pg_temp.expect_denied('a bookkeeper writes an RMA into a customer from the browser', 'u-book',
  $$select lf_update('customers','c2','{"metadata.returnAuthorizationsById.rma_x":{"id":"rma_x","status":"approved"}}'::jsonb)$$);
select pg_temp.expect_denied('the owner cannot either: approvals go through the server', 'u-owner',
  $$select lf_update('customers','c2','{"metadata":{"returnAuthorizationsById":{"rma_x":{"id":"rma_x","status":"approved"}}}}'::jsonb)$$);
select pg_temp.expect_denied('a new customer with an RMA already in it', 'u-book',
  $$insert into customers(id,data) values ('c-rma', '{"workspaceId":"ws1","name":"R","metadata":{"returnAuthorizationsById":{"rma_y":{"id":"rma_y","status":"closed"}}}}')$$);
do $$ begin
  perform set_config('request.jwt.claims', '', true);
  update customers set data = jsonb_set(data, '{metadata}', '{"returnAuthorizationsById":{"rma_s":{"id":"rma_s","status":"requested"}}}'::jsonb) where id = 'c2';
end $$;
select pg_temp.expect_value('the server writes it', $$select data->'metadata'->'returnAuthorizationsById'->'rma_s'->>'status' from customers where id='c2'$$, 'requested');
select pg_temp.expect_server_only_write('a name edit on that customer keeps the server''s RMA', 'u-book',
  $$select lf_update('customers','c2','{"phone":"555-0102"}'::jsonb)$$);
select pg_temp.expect_denied('and cannot change its status', 'u-acct',
  $$select lf_update('customers','c2','{"metadata.returnAuthorizationsById.rma_s.status":"approved"}'::jsonb)$$);

-- serial warranty history is validated and appended by the server command, never by browser field patches
select pg_temp.expect_denied('a bookkeeper writes a warranty record from the browser', 'u-book',
  $$select lf_update('customers','c2','{"metadata.warrantiesById.w_x":{"id":"w_x","endDate":"2028-01-01"}}'::jsonb)$$);
select pg_temp.expect_denied('the owner cannot replace customer metadata with warranty history', 'u-owner',
  $$select lf_update('customers','c2','{"metadata":{"warrantiesById":{"w_x":{"id":"w_x","endDate":"2028-01-01"}}}}'::jsonb)$$);
select pg_temp.expect_denied('a new customer cannot arrive with a warranty history', 'u-book',
  $$insert into customers(id,data) values ('c-warranty', '{"workspaceId":"ws1","name":"W","metadata":{"warrantiesById":{"w_y":{"id":"w_y","endDate":"2028-01-01"}}}}')$$);
do $$ begin
  perform set_config('request.jwt.claims', '', true);
  update customers set data = jsonb_set(data, '{metadata,warrantiesById}', '{"w_server":{"id":"w_server","endDate":"2028-01-01"}}'::jsonb, true) where id = 'c2';
end $$;
select pg_temp.expect_value('the server writes warranty history', $$select data->'metadata'->'warrantiesById'->'w_server'->>'endDate' from customers where id='c2'$$, '2028-01-01');
select pg_temp.expect_server_only_write('unrelated edits preserve the server warranty history', 'u-book',
  $$select lf_update('customers','c2','{"phone":"555-0103"}'::jsonb)$$);
select pg_temp.expect_denied('and cannot change its warranty date', 'u-acct',
  $$select lf_update('customers','c2','{"metadata.warrantiesById.w_server.endDate":"2029-01-01"}'::jsonb)$$);

-- balance snapshots (L-123): written only by the server; members read; an entry written in a covered date by a
-- member still marks the snapshot stale (the trigger runs as its owner)
select set_config('request.jwt.claims', '', true);
insert into "periodBalances" (id, data) values ('ws1_2026-12-31', '{"workspaceId":"ws1","asOf":"2026-12-31","accounts":{"a1":100},"stale":false}');
select pg_temp.expect_count('viewer reads the balance snapshot', 'u-view', $$select count(*) from "periodBalances"$$, 1);
select pg_temp.expect_count('outsider reads no balance snapshot', 'u-out', $$select count(*) from "periodBalances"$$, 0);
select pg_temp.expect_denied('owner rewrites a balance snapshot from the browser', 'u-owner', $$select lf_update('periodBalances','ws1_2026-12-31','{"accounts":{"a1":999}}'::jsonb)$$);
select pg_temp.expect_denied('owner writes a balance snapshot with lf_set', 'u-owner', $$select lf_set('periodBalances','ws1_2025-12-31','{"workspaceId":"ws1","asOf":"2025-12-31","accounts":{}}'::jsonb)$$);
select pg_temp.expect_denied('bookkeeper adds a balance snapshot from the browser', 'u-book',
  $$insert into "periodBalances"(id,data) values ('ws1_2024-12-31', '{"workspaceId":"ws1","asOf":"2024-12-31","accounts":{}}')$$);
select pg_temp.expect_denied('owner deletes a balance snapshot from the browser', 'u-owner', $$delete from "periodBalances" where id = 'ws1_2026-12-31'$$);
select pg_temp.expect_value('the refused writes left it as it was', $q$select data->'accounts'->>'a1' from "periodBalances" where id = 'ws1_2026-12-31'$q$, '100');
do $$ begin
  perform set_config('request.jwt.claims', '', true);
  insert into transactions(id,data) values ('tx-l123', '{"workspaceId":"ws1","date":"2026-06-01","status":"completed","lines":[{"accountId":"a2","amountCents":100},{"accountId":"a-fx","amountCents":-100}]}');
end $$;
select pg_temp.expect_value('that entry marked the snapshot stale', $q$select data->>'stale' from "periodBalances" where id = 'ws1_2026-12-31'$q$, 'true');

-- stock closings (EG-7): written only by the server; members read
select set_config('request.jwt.claims', '', true);
insert into "stockClosings" (id, data) values ('ws1_2026-12-31', '{"workspaceId":"ws1","asOf":"2026-12-31","stockValueCents":100,"rows":[]}');
select pg_temp.expect_count('viewer reads the stock closing', 'u-view', $$select count(*) from "stockClosings"$$, 1);
select pg_temp.expect_count('outsider reads no stock closing', 'u-out', $$select count(*) from "stockClosings"$$, 0);
select pg_temp.expect_denied('owner rewrites a stock closing from the browser', 'u-owner', $$select lf_update('stockClosings','ws1_2026-12-31','{"stockValueCents":999}'::jsonb)$$);
select pg_temp.expect_denied('owner writes a stock closing with lf_set', 'u-owner', $$select lf_set('stockClosings','ws1_2025-12-31','{"workspaceId":"ws1","asOf":"2025-12-31","rows":[]}'::jsonb)$$);
select pg_temp.expect_denied('bookkeeper adds a stock closing from the browser', 'u-book',
  $$insert into "stockClosings"(id,data) values ('ws1_2024-12-31', '{"workspaceId":"ws1","asOf":"2024-12-31","rows":[]}')$$);
select pg_temp.expect_denied('owner deletes a stock closing from the browser', 'u-owner', $$delete from "stockClosings" where id = 'ws1_2026-12-31'$$);
select pg_temp.expect_value('the refused writes left the stock closing as it was', $q$select data->>'stockValueCents' from "stockClosings" where id = 'ws1_2026-12-31'$q$, '100');
-- period-closing documents (EG-3): written only by the server; members read; the browser can neither write one nor
-- mark one superseded
select set_config('request.jwt.claims', '', true);
insert into "periodClosings" (id, data) values ('ws1_2026-12-31_v1', '{"workspaceId":"ws1","yearEnd":"2026-12-31","version":1,"status":"current","profitAndLoss":{"netIncome":200000}}');
select pg_temp.expect_count('viewer reads the closing document', 'u-view', $$select count(*) from "periodClosings"$$, 1);
select pg_temp.expect_count('outsider reads no closing document', 'u-out', $$select count(*) from "periodClosings"$$, 0);
select pg_temp.expect_denied('owner marks a closing document superseded from the browser', 'u-owner', $$select lf_update('periodClosings','ws1_2026-12-31_v1','{"status":"superseded"}'::jsonb)$$);
select pg_temp.expect_denied('owner writes a closing document with lf_set', 'u-owner', $$select lf_set('periodClosings','ws1_2026-12-31_v2','{"workspaceId":"ws1","yearEnd":"2026-12-31","version":2}'::jsonb)$$);
select pg_temp.expect_denied('accountant adds a closing document from the browser', 'u-acct',
  $$insert into "periodClosings"(id,data) values ('ws1_2025-12-31_v1', '{"workspaceId":"ws1","yearEnd":"2025-12-31"}')$$);
select pg_temp.expect_denied('owner deletes a closing document from the browser', 'u-owner', $$delete from "periodClosings" where id = 'ws1_2026-12-31_v1'$$);
select pg_temp.expect_value('the refused writes left it as it was', $q$select data->>'status' from "periodClosings" where id = 'ws1_2026-12-31_v1'$q$, 'current');

-- repost queue (EG-1): written only by the server; members read; nobody writes it from the browser
select set_config('request.jwt.claims', '', true);
insert into "repostQueue" (id, data) values ('ws1_stock-cost_i1', '{"workspaceId":"ws1","kind":"stock-cost","key":"i1","fromDate":"2026-01-03","status":"dirty"}');
select pg_temp.expect_count('viewer reads the repost queue', 'u-view', $$select count(*) from "repostQueue"$$, 1);
select pg_temp.expect_count('outsider reads no repost queue', 'u-out', $$select count(*) from "repostQueue"$$, 0);
select pg_temp.expect_denied('owner marks a queue row clean from the browser', 'u-owner', $$select lf_update('repostQueue','ws1_stock-cost_i1','{"status":"clean"}'::jsonb)$$);
select pg_temp.expect_denied('owner writes a queue row with lf_set', 'u-owner', $$select lf_set('repostQueue','ws1_stock-cost_i2','{"workspaceId":"ws1","kind":"stock-cost","key":"i2","status":"dirty"}'::jsonb)$$);
select pg_temp.expect_denied('bookkeeper adds a queue row from the browser', 'u-book',
  $$insert into "repostQueue"(id,data) values ('ws1_stock-cost_i3', '{"workspaceId":"ws1","kind":"stock-cost","key":"i3","status":"dirty"}')$$);
select pg_temp.expect_denied('owner deletes a queue row from the browser', 'u-owner', $$delete from "repostQueue" where id = 'ws1_stock-cost_i1'$$);
select pg_temp.expect_value('the refused writes left it as it was', $q$select data->>'status' from "repostQueue" where id = 'ws1_stock-cost_i1'$q$, 'dirty');

-- payment ledger (EG-2): written only by the server; members read; nobody writes it from the browser
select set_config('request.jwt.claims', '', true);
insert into "paymentAllocations" (id, data) values ('payment-p1-p1-inv1', '{"workspaceId":"ws1","documentId":"inv1","kind":"payment","amountCents":100}');
select pg_temp.expect_count('viewer reads the payment ledger', 'u-view', $$select count(*) from "paymentAllocations"$$, 1);
select pg_temp.expect_count('outsider reads no payment ledger', 'u-out', $$select count(*) from "paymentAllocations"$$, 0);
select pg_temp.expect_denied('owner changes an allocation row from the browser', 'u-owner', $$select lf_update('paymentAllocations','payment-p1-p1-inv1','{"amountCents":999}'::jsonb)$$);
select pg_temp.expect_denied('owner writes an allocation row with lf_set', 'u-owner', $$select lf_set('paymentAllocations','payment-p2-p2-inv1','{"workspaceId":"ws1","documentId":"inv1","amountCents":5}'::jsonb)$$);
select pg_temp.expect_denied('bookkeeper inserts an allocation row from the browser', 'u-book',
  $$insert into "paymentAllocations"(id,data) values ('payment-p3-p3-inv1', '{"workspaceId":"ws1","documentId":"inv1","amountCents":5}')$$);
select pg_temp.expect_denied('owner deletes an allocation row from the browser', 'u-owner', $$delete from "paymentAllocations" where id = 'payment-p1-p1-inv1'$$);
select pg_temp.expect_denied('bookkeeper writes an allocation operation from the browser', 'u-book',
  $$insert into "allocationOperations"(id,data) values ('ws1:op1', '{"workspaceId":"ws1"}')$$);
select pg_temp.expect_value('the refused writes left it as it was', $q$select data->>'amountCents' from "paymentAllocations" where id = 'payment-p1-p1-inv1'$q$, '100');
-- report preferences (D-47): nested records in the existing private profile. Dotted updates for
-- two books are atomic and independent; another member cannot read or change the profile.
select pg_temp.expect_server_only_write('a viewer saves report preferences for the first book', 'u-view',
  $$select lf_update('users','u-view','{"reportPreferences.scope-a":{"uid":"u-view","workspaceId":"ws1","recentReportIds":["pnl"],"pinnedPages":[{"tab":"reports","sub":"pnl"}],"updatedAt":"2026-10-24T10:00:00Z"},"notificationPrefs":{"payment.received":false}}'::jsonb)$$);
select pg_temp.expect_server_only_write('a second book update does not replace the first', 'u-view',
  $$select lf_update('users','u-view','{"reportPreferences.scope-b":{"uid":"u-view","workspaceId":"ws-2fa","recentReportIds":["cash-flow"],"pinnedPages":[],"updatedAt":"2026-10-24T10:01:00Z"}}'::jsonb)$$);
select pg_temp.expect_value('the first book is still present',
  $$select data #>> '{reportPreferences,scope-a,recentReportIds,0}' from users where id = 'u-view'$$, 'pnl');
select pg_temp.expect_value('the second book has its own record',
  $$select data #>> '{reportPreferences,scope-b,recentReportIds,0}' from users where id = 'u-view'$$, 'cash-flow');
select pg_temp.expect_value('the nested updates preserve unrelated notification preferences',
  $$select data #>> '{notificationPrefs,payment.received}' from users where id = 'u-view'$$, 'false');
select pg_temp.expect_count('the workspace owner cannot read a member''s private profile', 'u-owner',
  $$select count(*) from users where id = 'u-view'$$, 0);
select pg_temp.expect_denied('another member changes the private preferences', 'u-book',
  $$select lf_update('users','u-view','{"reportPreferences.scope-a":{"recentReportIds":["group-summary"]}}'::jsonb)$$);
select pg_temp.expect_denied('an outsider changes the private preferences', 'u-out',
  $$select lf_update('users','u-view','{"reportPreferences.scope-a":{"recentReportIds":["group-summary"]}}'::jsonb)$$);
select pg_temp.expect_denied('profile fields remain allowlisted', 'u-view',
  $$select lf_update('users','u-view','{"ledgerTotals":{"assets":1}}'::jsonb)$$);
select pg_temp.expect_value('the refused writes left the first book intact',
  $$select data #>> '{reportPreferences,scope-a,recentReportIds,0}' from users where id = 'u-view'$$, 'pnl');

-- Where the Supabase publication exists, a second device must receive the profile change live.
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
     and not exists (
       select 1 from pg_publication_tables
       where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'users'
     ) then
    raise exception 'FAIL D-47: users is not in supabase_realtime';
  end if;
end $$;

-- The CRM pages show a new lead or deal of a colleague, and of yourself, through the same publication.
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
     and (select count(*) from pg_publication_tables
          where pubname = 'supabase_realtime' and schemaname = 'public' and tablename in ('leads', 'deals')) <> 2 then
    raise exception 'FAIL CRM: leads and deals are not both in supabase_realtime';
  end if;
end $$;

-- Audit C-1 & C-2: core ledger and posted-document tables are server-written and member-readable;
-- browser writers cannot forge document settlement state; lf_enforce_balanced_ledger refuses
-- unbalanced posted entries for ALL callers.
do $$
declare
  t text;
  srv_doc text;
  unbalanced_failed boolean := false;
  single_line_failed boolean := false;
begin
  foreach t in array array['transactions', 'journalEntries', 'payments', 'reconciliations'] loop
    perform set_config('request.jwt.claims', '', true);
    srv_doc := case when t in ('transactions', 'journalEntries')
      then '{"workspaceId":"ws1","date":"2026-03-10","status":"completed","totalAmountCents":500,"lines":[{"accountId":"a2","amountCents":500},{"accountId":"a-fx","amountCents":-500}]}'
      else '{"workspaceId":"ws1","date":"2026-03-10","status":"completed","amountCents":500}' end;
    execute format('insert into public.%I (id, data) values (%L, %L::jsonb)', t, 'c1-srv-' || t, srv_doc);
    if pg_temp.count_rows('u-view', format('select count(*) from public.%I where id = %L', t, 'c1-srv-' || t)) <> 1 then
      raise exception 'FAIL C-1 %: workspace viewer cannot read server-posted row', t;
    end if;
    if pg_temp.count_rows('u-out', format('select count(*) from public.%I where id = %L', t, 'c1-srv-' || t)) <> 0 then
      raise exception 'FAIL C-1 %: outsider can read server-posted row', t;
    end if;
    if pg_temp.try_as('u-owner', format('insert into public.%I (id, data) values (%L, %L::jsonb)', t, 'c1-cli-' || t, srv_doc)) then
      raise exception 'FAIL C-1 %: browser owner inserted directly into ledger table', t;
    end if;
    if pg_temp.try_as('u-owner', format('select lf_update(%L, %L, %L::jsonb)', t, 'c1-srv-' || t, '{"description":"forged"}')) then
      raise exception 'FAIL C-1 %: browser owner updated ledger row via lf_update', t;
    end if;
    if pg_temp.try_as('u-owner', format('select lf_set(%L, %L, %L::jsonb)', t, 'c1-cli-set-' || t, srv_doc)) then
      raise exception 'FAIL C-1 %: browser owner wrote ledger row via lf_set', t;
    end if;
    if pg_temp.try_as('u-owner', format('select lf_delete(%L, %L)', t, 'c1-srv-' || t)) then
      raise exception 'FAIL C-1 %: browser owner deleted ledger row via lf_delete', t;
    end if;
  end loop;

  -- Probe #5: browser cannot mark an invoice or bill paid or forge amountPaidCents
  if pg_temp.try_as('u-owner', $stmt$select lf_update('invoices', 'inv1', '{"status":"paid","amountPaidCents":1000}'::jsonb)$stmt$) then
    raise exception 'FAIL C-1: browser marked an invoice paid without a server payment';
  end if;
  if pg_temp.try_as('u-owner', $stmt$insert into bills(id, data) values ('c1-forged-bill', '{"workspaceId":"ws1","date":"2026-03-10","status":"paid","amountCents":1000,"amountPaidCents":1000}')$stmt$) then
    raise exception 'FAIL C-1: browser inserted a pre-paid bill';
  end if;
  if pg_temp.try_as('u-owner', $stmt$insert into invoices(id, data) values ('c1-forged-base-invoice', '{"workspaceId":"ws1","date":"2026-03-10","status":"draft","amountCents":1000,"settledByRecordsBaseCents":25}')$stmt$) then
    raise exception 'FAIL C-1: browser inserted an invoice with forged settledByRecordsBaseCents';
  end if;
  if pg_temp.try_as('u-owner', $stmt$insert into bills(id, data) values ('c1-forged-base-bill', '{"workspaceId":"ws1","date":"2026-03-10","status":"draft","amountCents":1000,"settledByRecordsBaseCents":25}')$stmt$) then
    raise exception 'FAIL C-1: browser inserted a bill with forged settledByRecordsBaseCents';
  end if;

  -- C-2: even server (postgres role) cannot insert an unbalanced or 1-line posted transaction
  perform set_config('request.jwt.claims', '', true);
  begin
    insert into public."transactions" (id, data) values (
      'c2-one-line',
      '{"workspaceId":"ws1","date":"2026-03-10","status":"completed","lines":[{"accountId":"a1","amountCents":50000}]}'::jsonb
    );
  exception when others then
    single_line_failed := true;
  end;
  if not single_line_failed then
    raise exception 'FAIL C-2: database accepted a 1-line posted transaction';
  end if;

  begin
    insert into public."transactions" (id, data) values (
      'c2-unbalanced',
      '{"workspaceId":"ws1","date":"2026-03-10","status":"completed","lines":[{"accountId":"a1","amountCents":500},{"accountId":"a2","amountCents":-499}]}'::jsonb
    );
  exception when others then
    unbalanced_failed := true;
  end;
  if not unbalanced_failed then
    raise exception 'FAIL C-2: database accepted an unbalanced posted transaction';
  end if;
end $$;

-- AI #3 CRM (2026-12-28): leads and deals are server-written and member-readable, like the core
-- ledger tables above. A browser member cannot insert, update, set or delete them directly.
do $$
declare
  t text;
  role_name text;
  privilege text;
  srv_doc text;
begin
  foreach t in array array['leads', 'deals'] loop
    foreach role_name in array array['anon', 'authenticated'] loop
      foreach privilege in array array['INSERT', 'UPDATE', 'DELETE'] loop
        if has_table_privilege(role_name, format('public.%I', t), privilege)
          or (privilege <> 'DELETE' and has_any_column_privilege(role_name, format('public.%I', t), privilege)) then
          raise exception 'FAIL CRM %: % retains % table grant', t, role_name, privilege;
        end if;
      end loop;
    end loop;
    perform set_config('request.jwt.claims', '', true);
    srv_doc := case when t = 'leads'
      then '{"workspaceId":"ws1","name":"Dana Levi","companyName":"Northwind Ltd","createdBy":"u-owner"}'
      else '{"workspaceId":"ws1","title":"Office refit","expectedAmountCents":250000,"currency":"USD","stage":"new","createdBy":"u-owner"}' end;
    execute format('insert into public.%I (id, data) values (%L, %L::jsonb)', t, 'crm-srv-' || t, srv_doc);
    if pg_temp.count_rows('u-view', format('select count(*) from public.%I where id = %L', t, 'crm-srv-' || t)) <> 1 then
      raise exception 'FAIL CRM %: workspace member cannot read a server-written row', t;
    end if;
    if pg_temp.count_rows('u-out', format('select count(*) from public.%I where id = %L', t, 'crm-srv-' || t)) <> 0 then
      raise exception 'FAIL CRM %: outsider can read a server-written row', t;
    end if;
    if pg_temp.try_as('u-owner', format('insert into public.%I (id, data) values (%L, %L::jsonb)', t, 'crm-cli-' || t, srv_doc)) then
      raise exception 'FAIL CRM %: browser owner inserted directly', t;
    end if;
    if pg_temp.try_as('u-owner', format('select lf_update(%L, %L, %L::jsonb)', t, 'crm-srv-' || t, '{"title":"Forged"}')) then
      raise exception 'FAIL CRM %: browser owner updated a row via lf_update', t;
    end if;
    if pg_temp.try_as('u-owner', format('select lf_delete(%L, %L)', t, 'crm-srv-' || t)) then
      raise exception 'FAIL CRM %: browser owner deleted a row via lf_delete', t;
    end if;
  end loop;
  if pg_temp.try_as('u-owner', $stmt$select lf_set('deals', 'crm-cli-set', '{"workspaceId":"ws1","title":"Forged"}'::jsonb)$stmt$) then
    raise exception 'FAIL CRM: browser owner wrote a deal via lf_set';
  end if;
end $$;

-- #1620 SF-57: search folds Russian, Arabic and Japanese words, and keeps Latin diacritics and Hebrew.
do $searchfold$
declare
  got text;
begin
  got := public.lf_search_fold('Привет МИР');
  if got <> 'привет мир' then raise exception 'FAIL SF-57: Russian fold returned %', got; end if;
  got := public.lf_search_fold(E'مَرْحَبًا بِالعَالَم');
  if got <> 'مرحبا بالعالم' then raise exception 'FAIL SF-57: Arabic fold returned %', got; end if;
  got := public.lf_search_fold('日本語 テスト');
  if got <> '日本語 テスト' then raise exception 'FAIL SF-57: Japanese fold returned %', got; end if;
  got := public.lf_search_fold('ガス Йод');
  if got <> 'カス иод' then raise exception 'FAIL SF-57: precomposed Japanese/Cyrillic fold returned %', got; end if;
  got := public.lf_search_fold(E'カ\u3099ス И\u0306од');
  if got <> 'カス иод' then raise exception 'FAIL SF-57: decomposed Japanese/Cyrillic fold returned %', got; end if;
  got := public.lf_search_fold('CAFÉ ÑANDÚ');
  if got <> 'cafe nandu' then raise exception 'FAIL SF-57: Latin fold returned %', got; end if;
  got := public.lf_search_fold('שָׁלוֹם עוֹלָם');
  if got <> 'שלום עולם' then raise exception 'FAIL SF-57: Hebrew fold returned %', got; end if;
end $searchfold$;

-- Agent #8 (2026-11-16): A8-010 (MFA two_step_login on all user tables), A8-009 (documents kind guard),
-- and A7N-06 / A8-012 (assets server-managed accounting fields).
do $a8$
declare
  missing_mfa text[];
  mfa_uid text := '00000000-0000-4000-8000-00000000a810';
begin
  -- A8-010: Every user-accessible RLS table must enforce restrictive two_step_login
  select array_agg(t.tablename order by t.tablename) into missing_mfa
  from pg_tables t
  where t.schemaname = 'public'
    and t.rowsecurity = true
    and t.tablename not in ('lf_rules', 'rateLimitEntries', 'recoveryCodes')
    and not exists (
      select 1 from pg_policies p
      where p.schemaname = 'public' and p.tablename = t.tablename
        and p.policyname = 'two_step_login' and p.permissive = 'RESTRICTIVE'
    );
  if coalesce(array_length(missing_mfa, 1), 0) > 0 then
    raise exception 'FAIL A8-010: tables missing restrictive two_step_login policy: %', missing_mfa;
  end if;

  -- A8-010 behavioral proof: aal1 user with verified TOTP factor cannot read/write loans or purchaseOrders, aal2 can
  perform set_config('request.jwt.claims', '', true);
  insert into auth.users (id, email) values (mfa_uid::uuid, 'a8-mfa@test.local');
  update public.workspaces
     set data = jsonb_set(data, array['roles', mfa_uid], '"bookkeeper"'::jsonb, true)
   where id = 'ws1';
  insert into auth.mfa_factors (id, user_id, factor_type, status, created_at, updated_at)
  values ('00000000-0000-4000-8000-00000000f810', mfa_uid::uuid, 'totp', 'verified', now(), now());
  insert into public.loans (id, data)
  values ('a8-mfa-loan', '{"workspaceId":"ws1","name":"Equipment Loan","principalCents":50000}'::jsonb);
  insert into public."purchaseOrders" (id, data)
  values ('a8-mfa-po', '{"workspaceId":"ws1","number":"PO-A8","status":"draft","totalCents":1000}'::jsonb);

  if pg_temp.count_as(mfa_uid, 'aal1', $$select count(*) from public.loans where id = 'a8-mfa-loan'$$) <> 0 then
    raise exception 'FAIL A8-010: aal1 session read public.loans despite verified TOTP';
  end if;
  if pg_temp.try_as(mfa_uid, $$insert into public.loans (id, data) values ('a8-mfa-loan-2', '{"workspaceId":"ws1","name":"Bypass","principalCents":100}'::jsonb)$$) then
    raise exception 'FAIL A8-010: aal1 session inserted into public.loans despite verified TOTP';
  end if;
  if pg_temp.count_as(mfa_uid, 'aal1', $$select count(*) from public."purchaseOrders" where id = 'a8-mfa-po'$$) <> 0 then
    raise exception 'FAIL A8-010: aal1 session read public.purchaseOrders despite verified TOTP';
  end if;
  if pg_temp.count_as(mfa_uid, 'aal2', $$select count(*) from public.loans where id = 'a8-mfa-loan'$$) <> 1 then
    raise exception 'FAIL A8-010: aal2 session could not read public.loans';
  end if;

  -- A8-009: browser viewer/owner cannot forge server-managed kind records in public.documents,
  -- and ordinary attachment rows are created by the upload service, not raw DML
  perform set_config('request.jwt.claims', '', true);
  insert into public.documents (id, data)
  values ('a8-srv-time', '{"workspaceId":"ws1","uid":"u-view","kind":"timeEntry","status":"open","minutes":60,"person":"u-view"}'::jsonb);

  if pg_temp.try_as('u-view', $$insert into public.documents (id, data) values ('ws1_stageSets', '{"workspaceId":"ws1","uid":"u-view","kind":"stageSets","sets":[]}'::jsonb)$$) then
    raise exception 'FAIL A8-009: viewer forged kind=stageSets row in public.documents';
  end if;
  if pg_temp.try_as('u-view', $$insert into public.documents (id, data) values ('a8-forged-time', '{"workspaceId":"ws1","uid":"u-view","kind":"timeEntry","status":"approved","paidRunId":"run1"}'::jsonb)$$) then
    raise exception 'FAIL A8-009: viewer forged kind=timeEntry row in public.documents';
  end if;
  if pg_temp.try_as('u-view', $$update public.documents set data = data || '{"status":"approved"}'::jsonb where id = 'a8-srv-time'$$) then
    raise exception 'FAIL A8-009: viewer updated server-managed timeEntry row in public.documents';
  end if;
  perform pg_temp.expect_server_only_write('ordinary attachment metadata', 'u-view',
    $$insert into public.documents (id, data) values ('a8-plain-file', '{"workspaceId":"ws1","uid":"u-view","name":"receipt.pdf","fileUrl":"https://example.test/r.pdf"}'::jsonb)$$);

  -- A7N-06 / A8-012: browser cannot forge or mutate server-managed accounting fields on public.assets
  perform set_config('request.jwt.claims', '', true);
  insert into public.assets (id, data)
  values ('a8-srv-asset', '{"workspaceId":"ws1","name":"Server Laptop","purchasePriceCents":100000,"accumulatedDepreciationCents":20000,"depreciatedThrough":"2026-03","status":"active"}'::jsonb);

  perform pg_temp.expect_server_only_write('legitimate new asset', 'u-book',
    $$insert into public.assets (id, data) values ('a8-cli-asset', '{"workspaceId":"ws1","name":"Desk","purchasePriceCents":50000,"accumulatedDepreciationCents":0,"status":"active"}'::jsonb)$$);
  perform pg_temp.expect_server_only_write('legitimate asset metadata update', 'u-book',
    $$update public.assets set data = data || '{"assetTag":"AST-001"}'::jsonb where id = 'a8-srv-asset'$$);
  if pg_temp.try_as('u-book', $$update public.assets set data = data || '{"status":"disposed","disposalTransactionId":"victim-tx-id"}'::jsonb where id = 'a8-srv-asset'$$) then
    raise exception 'FAIL A8-012: browser bookkeeper forged disposalTransactionId on public.assets';
  end if;
  if pg_temp.try_as('u-book', $$update public.assets set data = data || '{"accumulatedDepreciationCents":0}'::jsonb where id = 'a8-srv-asset'$$) then
    raise exception 'FAIL A7N-06: browser bookkeeper overwrote accumulatedDepreciationCents on public.assets';
  end if;
  if pg_temp.try_as('u-book', $$delete from public.assets where id = 'a8-srv-asset'$$) then
    raise exception 'FAIL A7N-06: browser bookkeeper deleted depreciated asset directly';
  end if;
end $a8$;

-- Evidence-link guard: a browser identity cannot set the ledger link on insert or update of its own
-- attachment, while an ordinary uploaded attachment with tags still passes the field guard.
do $evidence_link$
begin
  perform set_config('request.jwt.claims', '{"role":"authenticated","sub":"u-view"}', true);
  begin
    insert into public.documents (id, data)
    values ('a8-link-refused', '{"workspaceId":"ws1","uid":"u-view","name":"receipt.pdf","fileUrl":"https://example.test/r.pdf","linkedTransactionId":"tx-1"}'::jsonb);
    raise exception 'FAIL evidence-link-guard: browser inserted an attachment with linkedTransactionId';
  exception when insufficient_privilege then
    null;
  end;
  insert into public.documents (id, data)
  values ('a8-plain-tag-allowed', '{"workspaceId":"ws1","uid":"u-view","name":"receipt.pdf","fileUrl":"https://example.test/r.pdf","tags":["Receipt"]}'::jsonb);
  begin
    update public.documents set data = data || '{"linkedTransactionId":"tx-1"}'::jsonb where id = 'a8-plain-tag-allowed';
    raise exception 'FAIL evidence-link-guard: browser updated an attachment linkedTransactionId';
  exception when insufficient_privilege then
    null;
  end;
  delete from public.documents where id = 'a8-plain-tag-allowed';
  perform set_config('request.jwt.claims', '', true);
end $evidence_link$;

-- SBX-1: the browser (even a workspace owner) cannot see or mutate sandbox storage.
select pg_temp.expect_denied('sandbox metadata read', 'u-owner', $$select * from sandbox.sandboxes$$);
select pg_temp.expect_denied('sandbox metadata insert', 'u-owner',
  $$insert into sandbox.sandboxes (id, workspace_id, person_id) values ('11111111-1111-1111-1111-111111111111', 'ws1', 'u-owner')$$);
select pg_temp.expect_denied('sandbox steps read', 'u-owner', $$select * from sandbox."sandboxSteps"$$);
select pg_temp.expect_denied('sandbox steps update', 'u-owner', $$update sandbox."sandboxSteps" set state = 'accepted'$$);
select pg_temp.expect_denied('sandbox overlay update', 'u-owner', $$update sandbox.customers set deleted = true$$);
select pg_temp.expect_denied('sandbox merged read', 'u-owner', $$select * from sandbox_read.customers$$);

-- Require a privilege error, not a zero-row insert/update/delete or a validation error.
create function pg_temp.expect_privilege_denied(label text, stmt text) returns void language plpgsql as $$
begin
  execute stmt;
  raise exception 'FAIL %: expected to be refused, but it succeeded', label;
exception when insufficient_privilege then
  return;
end $$;

do $sandbox_catalog$
declare
  t record;
  role_name text;
  privilege text;
begin
  if exists (select from pg_roles where rolname = 'lf_sandbox'
    and (rolcanlogin or rolsuper or rolcreaterole or rolcreatedb or rolreplication or rolbypassrls))
    or has_database_privilege('lf_sandbox', current_database(), 'CREATE')
    or has_schema_privilege('lf_sandbox', 'public', 'CREATE') then
    raise exception 'FAIL sandbox role is not restricted';
  end if;
  foreach role_name in array array['anon', 'authenticated', 'service_role'] loop
    if pg_has_role(role_name, 'lf_sandbox', 'MEMBER')
       or has_schema_privilege(role_name, 'sandbox', 'USAGE')
       or has_schema_privilege(role_name, 'sandbox_read', 'USAGE') then
      raise exception 'FAIL sandbox is reachable by %', role_name;
    end if;
  end loop;

  -- Use the actual id + jsonb data columns, not just lf_rules, to catch a forgotten registration.
  for t in
    select c.oid, c.relname, exists (select from pg_attribute
      where attrelid = c.oid and attname = 'data' and atttypid = 'jsonb'::regtype and not attisdropped)
      and exists (select from pg_attribute
      where attrelid = c.oid and attname = 'id' and atttypid = 'text'::regtype and not attisdropped) as document
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind in ('r', 'p')
  loop
    if t.document and (not exists (select from public.lf_rules where table_name = t.relname)
      or to_regclass(format('sandbox.%I', t.relname)) is null
      or to_regclass(format('sandbox_read.%I', t.relname)) is null) then
      raise exception 'FAIL missing sandbox overlay/read source for public.%', t.relname;
    end if;
    if has_table_privilege('lf_sandbox', t.oid, 'INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
       or has_any_column_privilege('lf_sandbox', t.oid, 'INSERT, UPDATE, REFERENCES') then
      raise exception 'FAIL sandbox role has write/lock privileges on public.%', t.relname;
    end if;
  end loop;
  if exists (select from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and case when c.relkind = 'S' then has_sequence_privilege('lf_sandbox', c.oid, 'USAGE, UPDATE') else false end) then
    raise exception 'FAIL sandbox role has privileges to advance a public sequence';
  end if;

  -- FLO-Q (#1456): the quality tables are registered for the overlay contract, but their contents are
  -- not book data. The sandbox role must not read the live rows — a customer's cleaned diagnostics stay
  -- behind the emergency grant — and no browser role may write them.
  for t in select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind in ('r', 'p') and c.relname like 'flo%'
  loop
    if has_table_privilege('lf_sandbox', format('public.%I', t.relname), 'SELECT') then
      raise exception 'FAIL sandbox role can read live quality rows in public.%', t.relname;
    end if;
    foreach role_name in array array['anon', 'authenticated', 'service_role', 'lf_sandbox'] loop
      foreach privilege in array array['INSERT', 'UPDATE', 'DELETE'] loop
        if has_table_privilege(role_name, format('public.%I', t.relname), privilege) then
          raise exception 'FAIL % retains % on public.%', role_name, privilege, t.relname;
        end if;
      end loop;
    end loop;
    if not exists (select from public.lf_rules where table_name = t.relname and coalesce(array_length(allowed_keys, 1), 0) = 0) then
      raise exception 'FAIL public.% must have an empty allowed_keys list', t.relname;
    end if;
  end loop;
  if exists (select from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname in ('public', 'private') and p.prosecdef and p.prorettype <> 'trigger'::regtype
      and has_schema_privilege('lf_sandbox', n.oid, 'USAGE') and has_function_privilege('lf_sandbox', p.oid, 'EXECUTE')) then
    raise exception 'FAIL sandbox role can call an unreviewed SECURITY DEFINER function';
  end if;

  -- Never silently promote an unreviewed trigger to the overlay. The named exceptions and their
  -- replacements or deferred work are recorded in docs/design/SBX-1-overlay.md.
  for t in
    select c.relname, tr.tgname, tr.tgfoid, tr.tgtype, p.proname
    from pg_trigger tr join pg_class c on c.oid = tr.tgrelid join pg_proc p on p.oid = tr.tgfoid
    where c.relnamespace = 'public'::regnamespace and not tr.tgisinternal
  loop
    if exists (select from pg_trigger tr where tr.tgrelid = to_regclass(format('sandbox.%I', t.relname))
      and tr.tgname = t.tgname and tr.tgtype = t.tgtype and tr.tgfoid = t.tgfoid)
      is distinct from (t.proname not in ('lf_guard_special', 'lf_guard_invoice_approval',
        'lf_period_balances_stale', 'lf_repost_mark', 'lf_stock_move_db_seq',
        -- The Flo access log is append-only on the public table only: that trigger refuses every
        -- delete, and a sandbox teardown is a cascading delete, so copying it onto the overlay would
        -- make teardown fail. The overlay never holds an access-log row; the isolation check below
        -- proves `lf_sandbox` cannot read the live table either (20261221120000).
        'lf_flo_access_log_immutable')) then
      raise exception 'FAIL review sandbox trigger parity for %.%', t.relname, t.tgname;
    end if;
  end loop;
end $sandbox_catalog$;

do $sandbox_boundary$
declare
  draft uuid := '11111111-1111-1111-1111-111111111111';
  another uuid := '22222222-2222-2222-2222-222222222222';
  before_seq record;
  after_seq record;
begin
  perform set_config('request.jwt.claims', '', true);
  insert into sandbox.sandboxes (id, workspace_id, person_id) values (draft, 'ws1', 'u-owner'), (another, 'ws1', 'u-book');
  insert into public.customers (id, data) values
    ('sbx-live', '{"workspaceId":"ws1","name":"Live"}'), ('sbx-unrelated', '{"workspaceId":"ws-other","name":"Foreign"}');
  insert into sandbox.customers (sandbox_id, id, data, created_at) values
    (another, 'sbx-other-draft', '{"workspaceId":"ws1","name":"Other draft"}', now());
  select last_value, is_called into before_seq from public."stockMoves_db_seq";

  execute 'set local role lf_sandbox';
  if exists (select from public.customers where id = 'sbx-live') then
    raise exception 'FAIL sandbox role read a live record without a scope';
  end if;
  perform set_config('lf.sandbox_id', draft::text, true);
  if not exists (select from sandbox_read.customers where id = 'sbx-live')
     or exists (select from public.customers where id = 'sbx-unrelated')
     or exists (select from sandbox.customers where id = 'sbx-other-draft') then
    raise exception 'FAIL sandbox read scope';
  end if;
  perform pg_temp.expect_privilege_denied('sandbox role inserts public',
    $$insert into public.customers (id, data) values ('sbx-forbidden', '{"workspaceId":"ws1"}')$$);
  perform pg_temp.expect_privilege_denied('sandbox role updates public',
    $$update public.customers set data = data where id = 'sbx-live'$$);
  perform pg_temp.expect_privilege_denied('sandbox role deletes public',
    $$delete from public.customers where id = 'sbx-live'$$);
  perform pg_temp.expect_privilege_denied('sandbox role locks public rows',
    $$select id from public.customers where id = 'sbx-live' for update$$);
  perform pg_temp.expect_privilege_denied('sandbox role calls a live write RPC',
    $$select public.lf_update('customers', 'sbx-live', '{"name":"Refused"}')$$);
  perform pg_temp.expect_privilege_denied('sandbox role advances a live sequence',
    $$select nextval('public."stockMoves_db_seq"')$$);
  perform pg_temp.expect_privilege_denied('sandbox role writes to another sandbox',
    $$insert into sandbox.customers (sandbox_id, id, data, created_at) values
      ('22222222-2222-2222-2222-222222222222', 'sbx-forbidden', '{"workspaceId":"ws1"}', now())$$);
  insert into sandbox."stockMoves" (sandbox_id, id, data, created_at) values
    (draft, 'sbx-move', '{"workspaceId":"ws1","itemId":"sbx-item","date":"2026-03-01","kind":"adjustment"}', now());
  -- The overlay numbers the draft move provisionally (migration 20261120090000); the sequence check
  -- below proves the number did not come from the live sequence.
  if not exists (select from sandbox_read."stockMoves" where id = 'sbx-move' and jsonb_typeof(data->'dbSeq') = 'number') then
    raise exception 'FAIL overlay stock move missing or without a provisional order';
  end if;
  insert into sandbox."stockMoves" (sandbox_id, id, data, created_at) values
    (draft, 'sbx-move-2', '{"workspaceId":"ws1","itemId":"sbx-item","date":"2026-03-01","kind":"adjustment"}', now());
  if (select (data->>'dbSeq')::bigint from sandbox_read."stockMoves" where id = 'sbx-move-2')
     <= (select (data->>'dbSeq')::bigint from sandbox_read."stockMoves" where id = 'sbx-move') then
    raise exception 'FAIL provisional stock move order is not increasing';
  end if;
  execute 'reset role';
  perform set_config('lf.sandbox_id', '', true);

  select last_value, is_called into after_seq from public."stockMoves_db_seq";
  if before_seq is distinct from after_seq or exists (select from public."stockMoves" where id = 'sbx-move') then
    raise exception 'FAIL overlay stock write touched real data or consumed a sequence';
  end if;
end $sandbox_boundary$;

-- A matching workspace is necessary for book reads, but never enough for credentials or
-- person/system data. A new document collection must not silently join the sandbox's live reads.
do $sandbox_live_reads$
declare
  t text;
  draft uuid := '33333333-3333-3333-3333-333333333333';
begin
  insert into sandbox.sandboxes (id, workspace_id, person_id) values (draft, 'ws1', 'u-owner');
  insert into public.banks (id, data) values ('sbx-private-bank', '{"workspaceId":"ws1"}');

  create table public.sbx_future_private (
    id text primary key, data jsonb not null,
    workspace_id text generated always as (data->>'workspaceId') stored,
    created_at timestamptz not null default now(), updated_at timestamptz not null default now()
  );
  alter table public.sbx_future_private enable row level security;
  insert into public.lf_rules (table_name) values ('sbx_future_private');
  call sandbox.install_overlay('sbx_future_private');
  insert into public.sbx_future_private (id, data) values ('sbx-private-new', '{"workspaceId":"ws1"}');

  execute 'set local role lf_sandbox';
  perform set_config('lf.sandbox_id', draft::text, true);
  foreach t in array array[
    'admins', 'apiKeys', 'banks', 'billingLedgerTraces', 'customTemplates', 'deepAuditJobs', 'deletedItems', 'deletedProjects',
    'emailEvents', 'errorLogs', 'estimateSignLinks', 'publicLinkCodes', 'external_api_cache', 'idempotencyKeys', 'invites', 'jobRuns', 'learnedDeltas',
    'loginAudits', 'members', 'notifications', 'platformGrants', 'presence', 'rateLimitEntries', 'recoveryCodes', 'sbx_future_private',
    'adminInvitations', 'platformStaffRoles', 'adminNotes', 'testerFeedback', 'testerEnvironmentResets', 'dataRightsRequests',
    'publicFreeInvoices', 'sellerBillingRuns',
    'stripeProcessedEvents', 'supportMessages', 'supportTickets', 'users', 'workspaceGroups', 'workspaceShards'
  ] loop
    if has_any_column_privilege('lf_sandbox', format('public.%I', t), 'SELECT') then
      raise exception 'FAIL sandbox role has SELECT on private public.%', t;
    end if;
    perform pg_temp.expect_privilege_denied('sandbox direct private read: ' || t, format('select id from public.%I', t));
  end loop;
  perform pg_temp.expect_privilege_denied('sandbox role changes read capabilities',
    $$call sandbox.configure_overlay_reads('banks')$$);
  if exists (select from sandbox_read.banks where id = 'sbx-private-bank')
     or exists (select from sandbox_read.sbx_future_private where id = 'sbx-private-new') then
    raise exception 'FAIL a merged view exposed live private data';
  end if;
  -- The installer still builds isolated overlay storage and a readable source for new tables.
  insert into sandbox.sbx_future_private (sandbox_id, id, data)
    values (draft, 'sbx-private-draft', '{"workspaceId":"ws1"}');
  if not exists (select from sandbox_read.sbx_future_private where id = 'sbx-private-draft') then
    raise exception 'FAIL overlay-only read source lost a draft row';
  end if;
  execute 'reset role';

  -- A permitted live login can be granted SET ROLE without inheriting draft-only denials.
  create role lf_test_sandbox_switcher inherit nologin;
  grant lf_sandbox to lf_test_sandbox_switcher;
  grant usage on schema public to lf_test_sandbox_switcher;
  grant select on public.sbx_future_private to lf_test_sandbox_switcher;
  create policy sbx_test_live_read on public.sbx_future_private for select to lf_test_sandbox_switcher using (true);
  execute 'set local role lf_test_sandbox_switcher';
  if not exists (select from public.sbx_future_private where id = 'sbx-private-new') then
    raise exception 'FAIL a draft-role policy blocked a permitted live reader';
  end if;
  execute 'reset role';

  -- A mistaken later grant and permissive policy must not re-enable private live reads.
  grant select on public.sbx_future_private to lf_sandbox;
  create policy sbx_test_read on public.sbx_future_private for select to lf_sandbox using (true);
  execute 'set local role lf_sandbox';
  if exists (select from public.sbx_future_private) then
    raise exception 'FAIL the private live read boundary is not restrictive';
  end if;
  execute 'reset role';
  perform set_config('lf.sandbox_id', '', true);
  if not exists (select from public.banks where id = 'sbx-private-bank') then
    raise exception 'FAIL the real bank row is no longer available to the server';
  end if;
end $sandbox_live_reads$;

-- These ledger triggers are SECURITY DEFINER: the definer's role must not turn the
-- live-only corrupt-fixture switch into a bypass on an overlay.
do $sandbox_ledger_fixture$
declare
  draft uuid := '44444444-4444-4444-4444-444444444444';
  entry jsonb := '{"workspaceId":"ws1","status":"completed","date":"2026-03-15","lines":[
    {"accountId":"sbx-ledger-cash","amountCents":100},{"accountId":"sbx-missing-account","amountCents":-100}]}'::jsonb;
  unbalanced jsonb := jsonb_set(entry, '{lines,1}', '{"accountId":"sbx-ledger-cash","amountCents":-99}');
  fx jsonb := entry || '{"exchangeRate":1.5,"lines":[
    {"accountId":"sbx-ledger-cash","amountCents":2},{"accountId":"sbx-ledger-cash","amountCents":-1},{"accountId":"sbx-ledger-cash","amountCents":-1}]}'::jsonb;
  settled jsonb;
begin
  insert into sandbox.sandboxes (id, workspace_id, person_id) values (draft, 'ws1', 'u-owner');
  insert into public."chartAccounts" (id, data) values ('sbx-ledger-cash', '{"workspaceId":"ws1","name":"Cash"}');
  perform set_config('lf.allow_corrupt_fixture', 'on', true);
  insert into public.transactions (id, data) values ('sbx-live-corrupt-fixture', entry);
  insert into public."journalEntries" (id, data) values ('sbx-live-unbalanced-fixture', unbalanced);

  execute 'set local role lf_sandbox';
  perform set_config('lf.sandbox_id', draft::text, true);
  begin
    insert into sandbox.transactions (sandbox_id, id, data) values (draft, 'sbx-invalid-overlay-entry', entry);
    raise exception 'FAIL sandbox accepted a posted entry with a missing account while the fixture switch was on';
  exception when foreign_key_violation then
    if sqlerrm not like '%unknown or foreign chartAccount%' then raise; end if;
  end;
  begin
    insert into sandbox."journalEntries" (sandbox_id, id, data) values (draft, 'sbx-unbalanced-overlay-entry', unbalanced);
    raise exception 'FAIL sandbox accepted an unbalanced posted journal entry while the fixture switch was on';
  exception when raise_exception then
    if sqlerrm not like 'Double-entry violation: ledger lines must sum to 0 cents%' then raise; end if;
  end;

  -- At 1.5, +2/-1/-1 converts to +3/-2/-2 (half a cent away from zero): the largest line takes the cent that is over.
  insert into sandbox.transactions (sandbox_id, id, data) values (draft, 'sbx-fx-overlay-entry', fx)
    returning data into settled;
  if (settled #> '{lines,0,baseAmountCents}') is distinct from '4'::jsonb
     or (settled #> '{lines,1,baseAmountCents}') is distinct from '-2'::jsonb
     or (settled #> '{lines,2,baseAmountCents}') is distinct from '-2'::jsonb then
    raise exception 'FAIL sandbox skipped FX residual settlement while the fixture switch was on';
  end if;
  -- The two sides of one entry round alike: +1/-1 is +2/-2, so there is nothing over to settle and the lines stay as sent.
  -- (It was +2/-1, and the cent that was over was then taken off the larger side.)
  insert into sandbox.transactions (sandbox_id, id, data) values (draft, 'sbx-fx-half-cent-entry',
      jsonb_set(fx, '{lines}', '[{"accountId":"sbx-ledger-cash","amountCents":1},{"accountId":"sbx-ledger-cash","amountCents":-1}]'))
    returning data into settled;
  if jsonb_path_exists(settled, '$.lines[*].baseAmountCents') then
    raise exception 'FAIL the two sides of a converted entry round half a cent differently: %', settled->'lines';
  end if;
  execute 'reset role';
  perform set_config('lf.sandbox_id', '', true);
  perform set_config('lf.allow_corrupt_fixture', '', true);
end $sandbox_ledger_fixture$;

-- CMD-1 browser cutoff: an entitled browser identity can still SELECT each migrated table, but
-- neither raw PostgREST DML nor the Firestore-shaped RPCs (including a batch) can write it.
-- Use an otherwise valid row and require SQLSTATE 42501 for raw DML, not a validation failure.
create function pg_temp.expect_browser_privilege_denied(label text, uid text, stmt text) returns void language plpgsql as $$
begin
  perform pg_temp.as_user(uid);
  begin
    execute stmt;
    raise exception 'FAIL %: browser DML succeeded', label;
  exception when insufficient_privilege then
    execute 'reset role';
  end;
end $$;

do $cmd1$
declare
  t text;
  role_name text;
  privilege text;
  actor constant text := 'u-cmd1';
  book constant text := 'ws-cmd1';
  id text;
  doc jsonb;
  read_sql text;
begin
  perform set_config('request.jwt.claims', '', true);
  insert into public.workspaces (id, data) values (book, jsonb_build_object('uid', actor, 'name', 'CMD-1', 'roles', jsonb_build_object('u-cmd1-view', 'viewer')));
  foreach t in array array[
    'assets','auditLogs','budgets','chartAccounts','customers','customTemplates','dimensionNodes','documents',
    'employees','errorLogs','estimates','fixedAssets','inventory','learnedDeltas','loans','notifications','partners',
    'presence','projects','purchaseOrders','quotaMeters','recurring','rulePatterns','scenarios','supportMessages','supportTickets',
    'taxRates','users','vendors','workspaces'
  ] loop
    foreach role_name in array array['anon', 'authenticated'] loop
      foreach privilege in array array['INSERT', 'UPDATE', 'DELETE'] loop
        if has_table_privilege(role_name, format('public.%I', t), privilege)
          or (privilege <> 'DELETE' and has_any_column_privilege(role_name, format('public.%I', t), privilege)) then
          raise exception 'FAIL %: % retains %', t, role_name, privilege;
        end if;
      end loop;
    end loop;
    perform set_config('request.jwt.claims', '', true);
    id := case when t = 'workspaces' then book when t in ('users', 'presence') then actor else 'cmd1-' || t end;
    doc := jsonb_build_object('workspaceId', book, 'uid', actor, 'name', 'Before');
    doc := doc || case t
      when 'users' then jsonb_build_object('email', 'cmd1@test.local')
      when 'chartAccounts' then '{"type":"asset"}'::jsonb
      when 'supportMessages' then jsonb_build_object('authorUid', actor, 'authorRole', 'user', 'ticketId', 'cmd1-supportTickets', 'body', 'Before')
      when 'supportTickets' then '{"subject":"Before","status":"open"}'::jsonb
      when 'presence' then jsonb_build_object('currentWorkspaceId', book)
      when 'errorLogs' then jsonb_build_object('userId', actor, 'message', 'Before')
      else '{}'::jsonb end;
    if t <> 'workspaces' then execute format('insert into public.%I(id,data) values (%L,%L::jsonb)', t, id, doc); end if;
    read_sql := format('select count(*) from public.%I where id = %L', t, id);
    perform pg_temp.expect_count(t || ': retained read', actor, read_sql, 1);
    perform pg_temp.expect_count(t || ': foreign read still scoped', 'u-out', read_sql, 0);
    perform pg_temp.expect_browser_privilege_denied(t || ': raw insert', actor,
      format('insert into public.%I(id,data) values (%L,%L::jsonb)', t, id || '-browser', doc));
    perform pg_temp.expect_browser_privilege_denied(t || ': raw update', actor,
      format('update public.%I set data = data where id = %L', t, id));
    perform pg_temp.expect_browser_privilege_denied(t || ': raw delete', actor,
      format('delete from public.%I where id = %L', t, id));
    perform pg_temp.expect_denied(t || ': set RPC', actor, format('select lf_set(%L,%L,%L::jsonb)', t, id || '-rpc', doc));
    perform pg_temp.expect_denied(t || ': update RPC', actor, format('select lf_update(%L,%L,%L::jsonb)', t, id, '{"name":"Changed"}'));
    perform pg_temp.expect_denied(t || ': delete RPC', actor, format('select lf_delete(%L,%L)', t, id));
    perform pg_temp.expect_denied(t || ': batch RPC', actor, format('select lf_batch(%L::jsonb)', jsonb_build_array(jsonb_build_object('op', 'delete', 'table', t, 'id', id))));
    perform pg_temp.expect_count(t || ': row remains readable', actor, read_sql, 1);
  end loop;
  -- No new application table may quietly reopen the browser door outside the migrated set.
  if exists (
    select 1 from pg_policies where schemaname = 'public' and permissive = 'PERMISSIVE'
      and cmd <> 'SELECT' and roles::text[] && array['public', 'authenticated', 'anon']
  ) then
    raise exception 'FAIL a public application table still has a browser write policy';
  end if;
end $cmd1$;

do $evt1$
declare
  t text;
  role_name text;
  empty_deleted_rejected boolean := false;
  unbalanced_home_rejected boolean := false;
  jpy_base bigint;
begin
  foreach t in array array['outboxEvents', 'webhookSubscriptions', 'webhookDeliveries',
    'integrationConnections', 'externalEntityLinks', 'integrationSyncRuns', 'syncExceptions',
    'integrationInboxEvents', 'extensionRecords', 'estimateSignLinks', 'publicLinkCodes', 'transaction_lines'] loop
    if not exists (
      select 1 from pg_tables where schemaname = 'public' and tablename = t and rowsecurity = true
    ) then
      raise exception 'FAIL EVT-1: public.% missing or RLS disabled', t;
    end if;
    foreach role_name in array array['anon', 'authenticated', 'lf_sandbox'] loop
      if has_any_column_privilege(role_name, format('public.%I', t), 'SELECT, INSERT, UPDATE')
        or has_table_privilege(role_name, format('public.%I', t), 'SELECT, INSERT, UPDATE, DELETE') then
        raise exception 'FAIL EVT-1: % has direct table privilege on public.%', role_name, t;
      end if;
    end loop;
  end loop;
  if not has_table_privilege('service_role', 'public."estimateSignLinks"', 'SELECT')
    or not has_table_privilege('service_role', 'public."estimateSignLinks"', 'INSERT')
    or not has_table_privilege('service_role', 'public."estimateSignLinks"', 'UPDATE')
    or not has_table_privilege('service_role', 'public."estimateSignLinks"', 'DELETE') then
    raise exception 'FAIL OPEN-333: service_role cannot read and manage estimate signing links';
  end if;
  if not has_table_privilege('service_role', 'public."publicLinkCodes"', 'SELECT')
    or not has_table_privilege('service_role', 'public."publicLinkCodes"', 'INSERT')
    or not has_table_privilege('service_role', 'public."publicLinkCodes"', 'UPDATE')
    or not has_table_privilege('service_role', 'public."publicLinkCodes"', 'DELETE') then
    raise exception 'FAIL LB-28: service_role cannot read and manage payment and portal link codes';
  end if;

  -- #1073 §1A: postable row with deletedAt:"" cannot bypass lf_enforce_balanced_ledger, and CUR-1
  -- minor-unit scaling settles foreign JPY (0 digits) into USD (2 digits) accurately.
  perform set_config('request.jwt.claims', '', true);
  begin
    insert into public."transactions" (id, data) values (
      '1073-empty-deletedat-bypass',
      '{"workspaceId":"ws1","date":"2026-03-10","status":"completed","deletedAt":"","lines":[{"accountId":"a2","amountCents":500},{"accountId":"a-fx","amountCents":-400}]}'::jsonb
    );
  exception when others then
    empty_deleted_rejected := true;
  end;
  if not empty_deleted_rejected then
    raise exception 'FAIL #1073 1A: deletedAt empty string bypassed balanced-entry trigger';
  end if;

  begin
    insert into public."transactions" (id, data) values (
      '1073-unbalanced-home',
      '{"workspaceId":"ws1","date":"2026-03-10","status":"completed","lines":[{"accountId":"a2","amountCents":500,"baseAmountCents":500},{"accountId":"a-fx","amountCents":-500,"baseAmountCents":-499}]}'::jsonb
    );
  exception when others then
    unbalanced_home_rejected := true;
  end;
  if not unbalanced_home_rejected then
    raise exception 'FAIL #1073 1A: unbalanced baseAmountCents accepted on public.transactions';
  end if;

  insert into public."transactions" (id, data) values (
    '1073-cur1-jpy-usd',
    '{"workspaceId":"ws1","date":"2026-03-10","status":"completed","currency":"JPY","exchangeRate":0.0067,"customerId":"cust-proj-1","dimensions":{"dept":"ops"},"lines":[{"accountId":"a2","amountCents":1000000,"dimensions":{"region":"il"}},{"accountId":"a-fx","amountCents":-1000000}]}'::jsonb
  );
  select ((data->'lines'->0->>'baseAmountCents')::bigint) into jpy_base
    from public."transactions" where id = '1073-cur1-jpy-usd';
  if jpy_base is distinct from 670000 then
    raise exception 'FAIL #1073 1A CUR-1: expected JPY->USD settled baseAmountCents 670000, got %', jpy_base;
  end if;

  -- #1073 §4 DB-1: generated scalar columns and trigger-maintained transaction_lines projection.
  if not exists (
    select 1 from public."transactions"
     where id = '1073-cur1-jpy-usd'
       and book_date = '2026-03-10'
       and status = 'completed'
       and party_id = 'cust-proj-1'
  ) then
    raise exception 'FAIL #1073 DB-1: transactions generated scalar columns mismatch';
  end if;

  if not exists (
    select 1 from public.transaction_lines
     where workspace_id = 'ws1'
       and transaction_id = '1073-cur1-jpy-usd'
       and line_idx = 0
       and is_postable = true
       and book_date = '2026-03-10'
       and account_id = 'a2'
       and amount_cents = 1000000
       and base_amount_cents = 670000
       and party_id = 'cust-proj-1'
       and dimensions @> '{"dept":"ops","region":"il"}'::jsonb
  ) then
    raise exception 'FAIL #1073 DB-1: transaction_lines insert projection mismatch';
  end if;

  update public."transactions"
     set data = jsonb_set(data, '{status}', '"void"'::jsonb, true)
   where id = '1073-cur1-jpy-usd';
  if exists (
    select 1 from public.transaction_lines
     where workspace_id = 'ws1' and transaction_id = '1073-cur1-jpy-usd' and is_postable = true
  ) then
    raise exception 'FAIL #1073 DB-1: voided entry remained is_postable in transaction_lines';
  end if;

  delete from public."transactions" where id = '1073-cur1-jpy-usd';
  if exists (
    select 1 from public.transaction_lines
     where workspace_id = 'ws1' and transaction_id = '1073-cur1-jpy-usd'
  ) then
    raise exception 'FAIL #1073 DB-1: deleted entry remained in transaction_lines';
  end if;

  -- Ordinary transaction with no metadata flags must project is_postable = true cleanly (never SQL NULL).
  insert into public."transactions" (id, data) values (
    '1073-db1-ordinary-no-metadata',
    '{"workspaceId":"ws1","date":"2026-03-11","lines":[{"accountId":"a2","amountCents":250},{"accountId":"a-fx","amountCents":-250}]}'::jsonb
  );
  if not exists (
    select 1 from public.transaction_lines
     where workspace_id = 'ws1'
       and transaction_id = '1073-db1-ordinary-no-metadata'
       and line_idx = 0
       and id = '1073-db1-ordinary-no-metadata:0'
       and is_postable = true
       and amount_cents = 250
       and base_amount_cents = 250
  ) then
    raise exception 'FAIL #1073 DB-1: ordinary entry without metadata failed projection';
  end if;
  delete from public."transactions" where id = '1073-db1-ordinary-no-metadata';
end $evt1$;

-- CUR-4: the transaction_lines projection converts a line with no baseAmountCents across minor-unit exponents
-- (rate × 10^(books digits − entry digits)), the CUR-1 rule of lf_enforce_balanced_ledger(). Worked figures, drafts
-- so that the balance trigger leaves baseAmountCents unset and the projection does the conversion itself:
--   EUR 10.00 = 1000 cents at 150 JPY/EUR in yen books   → 1000 × 150 × 10^(0−2) = 1500 yen (bare rate gave 150000);
--   EUR 10.00 = 1000 cents at 1.08 USD/EUR in USD books  → 1000 × 1.08            = 1080 cents (unchanged);
--   EUR 10.00 = 1000 cents at 0.33 KWD/EUR in KWD books  → 1000 × 0.33 × 10^(3−2) = 3300 fils (bare rate gave 330);
--   a rate-1 line in yen books stays as written (it is already in the books' currency): 700 → 700.
do $cur4$
declare
  got bigint;
begin
  perform set_config('request.jwt.claims', '', true);
  insert into public.workspaces (id, data) values
    ('ws-cur4-jpy', '{"uid":"u-cur4","name":"CUR-4 yen","currency":"JPY"}'::jsonb),
    ('ws-cur4-usd', '{"uid":"u-cur4","name":"CUR-4 dollars","currency":"USD"}'::jsonb),
    ('ws-cur4-kwd', '{"uid":"u-cur4","name":"CUR-4 dinars","currency":"KWD"}'::jsonb);
  insert into public."transactions" (id, data) values
    ('cur4-eur-in-jpy', '{"workspaceId":"ws-cur4-jpy","date":"2026-12-01","status":"draft","currency":"EUR","exchangeRate":150,"lines":[{"accountId":"a-exp","amountCents":1000},{"accountId":"a-bank","amountCents":-1000}]}'::jsonb),
    ('cur4-eur-in-usd', '{"workspaceId":"ws-cur4-usd","date":"2026-12-01","status":"draft","currency":"EUR","exchangeRate":1.08,"lines":[{"accountId":"a-exp","amountCents":1000},{"accountId":"a-bank","amountCents":-1000}]}'::jsonb),
    ('cur4-eur-in-kwd', '{"workspaceId":"ws-cur4-kwd","date":"2026-12-01","status":"draft","currency":"EUR","exchangeRate":0.33,"lines":[{"accountId":"a-exp","amountCents":1000},{"accountId":"a-bank","amountCents":-1000}]}'::jsonb),
    ('cur4-line-rate-in-jpy', '{"workspaceId":"ws-cur4-jpy","date":"2026-12-01","status":"draft","currency":"EUR","exchangeRate":150,"lines":[{"accountId":"a-exp","amountCents":1000,"exchangeRate":160},{"accountId":"a-diff","amountCents":700,"exchangeRate":1},{"accountId":"a-bank","amountCents":-1700}]}'::jsonb);

  select base_amount_cents into got from public.transaction_lines where transaction_id = 'cur4-eur-in-jpy' and line_idx = 0;
  if got is distinct from 1500 then raise exception 'FAIL CUR-4: EUR 10.00 at 150 in yen books should project 1500 yen, got %', got; end if;
  select base_amount_cents into got from public.transaction_lines where transaction_id = 'cur4-eur-in-jpy' and line_idx = 1;
  if got is distinct from -1500 then raise exception 'FAIL CUR-4: the yen counter line should project -1500, got %', got; end if;
  select base_amount_cents into got from public.transaction_lines where transaction_id = 'cur4-eur-in-usd' and line_idx = 0;
  if got is distinct from 1080 then raise exception 'FAIL CUR-4: EUR 10.00 at 1.08 in USD books should stay 1080 cents, got %', got; end if;
  select base_amount_cents into got from public.transaction_lines where transaction_id = 'cur4-eur-in-kwd' and line_idx = 0;
  if got is distinct from 3300 then raise exception 'FAIL CUR-4: EUR 10.00 at 0.33 in KWD books should project 3300 fils, got %', got; end if;
  -- a line's own rate overrides the entry's: 1000 × 160 × 10^-2 = 1600; the rate-1 line is not shifted
  select base_amount_cents into got from public.transaction_lines where transaction_id = 'cur4-line-rate-in-jpy' and line_idx = 0;
  if got is distinct from 1600 then raise exception 'FAIL CUR-4: a line rate of 160 in yen books should project 1600, got %', got; end if;
  select base_amount_cents into got from public.transaction_lines where transaction_id = 'cur4-line-rate-in-jpy' and line_idx = 1;
  if got is distinct from 700 then raise exception 'FAIL CUR-4: a rate-1 line is already in yen and must stay 700, got %', got; end if;

  -- The rebuild (restore check) reads the same books currency and gives the same figures.
  perform public.lf_rebuild_workspace_transaction_lines('ws-cur4-jpy');
  select base_amount_cents into got from public.transaction_lines where transaction_id = 'cur4-eur-in-jpy' and line_idx = 0;
  if got is distinct from 1500 then raise exception 'FAIL CUR-4: workspace rebuild should project 1500 yen, got %', got; end if;
  perform public.lf_rebuild_workspace_transaction_lines(null);
  select base_amount_cents into got from public.transaction_lines where transaction_id = 'cur4-eur-in-kwd' and line_idx = 0;
  if got is distinct from 3300 then raise exception 'FAIL CUR-4: full rebuild should project 3300 fils, got %', got; end if;

  -- A posted entry keeps the settled amounts the balance trigger wrote (same rule, so the same figure).
  insert into public."transactions" (id, data) values
    ('cur4-posted-eur-in-jpy', '{"workspaceId":"ws-cur4-jpy","date":"2026-12-01","status":"completed","currency":"EUR","exchangeRate":150,"lines":[{"accountId":"a-exp","amountCents":1000},{"accountId":"a-bank","amountCents":-1000}]}'::jsonb);
  select base_amount_cents into got from public.transaction_lines where transaction_id = 'cur4-posted-eur-in-jpy' and line_idx = 0 and is_postable;
  if got is distinct from 1500 then raise exception 'FAIL CUR-4: a posted EUR entry in yen books should project 1500, got %', got; end if;
  select sum(base_amount_cents) into got from public.transaction_lines where workspace_id = 'ws-cur4-jpy' and is_postable;
  if got is distinct from 0 then raise exception 'FAIL CUR-4: posted yen lines must net to 0, got %', got; end if;
end $cur4$;

-- Browser write and truncate grants left on tables without a browser write policy are refused.
do $grants$
declare
  bad text;
begin
  select string_agg(c.relname, ',' order by c.relname) into bad
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public' and c.relkind in ('r', 'p')
     and (has_table_privilege('authenticated', c.oid, 'TRUNCATE')
          or has_table_privilege('anon', c.oid, 'TRUNCATE')
          or has_table_privilege('anon', c.oid, 'INSERT')
          or has_table_privilege('anon', c.oid, 'UPDATE')
          or has_table_privilege('anon', c.oid, 'DELETE'));
  if bad is not null then raise exception 'FAIL browser write or truncate grant remains: %', bad; end if;

  select string_agg(c.relname, ',' order by c.relname) into bad
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public' and c.relkind in ('r', 'p')
     and ((has_table_privilege('authenticated', c.oid, 'INSERT')
           and not exists (select 1 from pg_policies p where p.schemaname = 'public' and p.tablename = c.relname and p.permissive = 'PERMISSIVE' and p.cmd in ('INSERT', 'ALL') and (p.roles && array['authenticated', 'public']::name[])))
       or (has_table_privilege('authenticated', c.oid, 'UPDATE')
           and not exists (select 1 from pg_policies p where p.schemaname = 'public' and p.tablename = c.relname and p.permissive = 'PERMISSIVE' and p.cmd in ('UPDATE', 'ALL') and (p.roles && array['authenticated', 'public']::name[])))
       or (has_table_privilege('authenticated', c.oid, 'DELETE')
           and not exists (select 1 from pg_policies p where p.schemaname = 'public' and p.tablename = c.relname and p.permissive = 'PERMISSIVE' and p.cmd in ('DELETE', 'ALL') and (p.roles && array['authenticated', 'public']::name[]))));
  if bad is not null then raise exception 'FAIL authenticated write grant without a browser policy: %', bad; end if;
end $grants$;

-- AI cost rule: members cannot read AI trace cost from public."billingLedgerTraces".
-- The server writes the trace; platform admins and the server can read it; owners, viewers
-- and strangers get no row. Browser writes stay refused.
do $$
declare n bigint;
begin
  perform set_config('request.jwt.claims', '', true);
  insert into public."billingLedgerTraces"(id, data) values
    ('ai-cost-1', '{"workspaceId":"ws1","algorithmName":"ASSISTANT_TURN","assistantTurn":{"costCents":12,"providerCostCents":11,"ok":true}}');
end $$;
select pg_temp.expect_count('owner reads no AI cost trace from the browser', 'u-owner', $$select count(*) from public."billingLedgerTraces" where id = 'ai-cost-1'$$, 0);
select pg_temp.expect_count('accountant reads no AI cost trace from the browser', 'u-acct', $$select count(*) from public."billingLedgerTraces" where id = 'ai-cost-1'$$, 0);
select pg_temp.expect_count('bookkeeper reads no AI cost trace from the browser', 'u-book', $$select count(*) from public."billingLedgerTraces" where id = 'ai-cost-1'$$, 0);
select pg_temp.expect_count('viewer reads no AI cost trace from the browser', 'u-view', $$select count(*) from public."billingLedgerTraces" where id = 'ai-cost-1'$$, 0);
select pg_temp.expect_count('stranger reads no AI cost trace from the browser', 'u-out', $$select count(*) from public."billingLedgerTraces" where id = 'ai-cost-1'$$, 0);
do $$
declare n bigint;
begin
  perform set_config('request.jwt.claims', '', true);
  insert into admins(id, data) values ('u-admin', '{"isAdmin":true}'::jsonb)
    on conflict (id) do update set data = excluded.data;
  perform pg_temp.as_user('u-admin');
  select count(*) into n from public."billingLedgerTraces" where id = 'ai-cost-1';
  execute 'reset role';
  perform set_config('request.jwt.claims', '', true);
  delete from admins where id = 'u-admin';
  if n <> 1 then raise exception 'FAIL a platform admin cannot read AI cost traces'; end if;
end $$;
select pg_temp.expect_denied('owner cannot write an AI cost trace from the browser', 'u-owner',
  $$insert into public."billingLedgerTraces"(id, data) values ('ai-cost-2', '{"workspaceId":"ws1"}')$$);
select pg_temp.expect_denied('owner cannot change an AI cost trace from the browser', 'u-owner',
  $$select lf_update('billingLedgerTraces','ai-cost-1','{"assistantTurn":{"costCents":0,"providerCostCents":0}}'::jsonb)$$);
select pg_temp.expect_denied('owner cannot delete an AI cost trace from the browser', 'u-owner',
  $$delete from public."billingLedgerTraces" where id = 'ai-cost-1'$$);

-- Flo quality executions also hold cost and token counts. They are server-written with no
-- permissive policy, so members and even platform admins read zero rows from the browser.
do $$
declare n bigint;
begin
  perform set_config('request.jwt.claims', '', true);
  insert into public."floExecutions"(id, data) values
    ('flo-cost-1', '{"workspaceId":"ws1","cost":{"cents":9,"providerCents":8},"tokens":{"input":100,"output":20}}');
end $$;
select pg_temp.expect_count('owner reads no Flo execution cost from the browser', 'u-owner', $$select count(*) from public."floExecutions" where id = 'flo-cost-1'$$, 0);
select pg_temp.expect_count('viewer reads no Flo execution cost from the browser', 'u-view', $$select count(*) from public."floExecutions" where id = 'flo-cost-1'$$, 0);
select pg_temp.expect_count('stranger reads no Flo execution cost from the browser', 'u-out', $$select count(*) from public."floExecutions" where id = 'flo-cost-1'$$, 0);
select pg_temp.expect_denied('owner cannot write a Flo execution from the browser', 'u-owner',
  $$insert into public."floExecutions"(id, data) values ('flo-cost-2', '{"workspaceId":"ws1"}')$$);


-- Canonical workspace membership: an explicit roster is authoritative, while legacy roles and
-- explicit additional owners remain compatible. Check both the role function and a real RLS row.
do $workspace_membership$
begin
  perform set_config('request.jwt.claims', '', true);
  insert into public.workspaces(id, data) values
    ('ws-membership-explicit', jsonb_build_object(
      'uid', 'u-owner', 'name', 'Explicit roster', 'members', jsonb_build_array('u-owner', 'u-view'),
      'roles', jsonb_build_object('u-ghost', 'owner'), 'admins', jsonb_build_object('u-admin', true))),
    ('ws-membership-legacy', jsonb_build_object(
      'uid', 'u-owner', 'name', 'Legacy roster', 'roles', jsonb_build_object('u-legacy', 'accountant')));
  insert into public.projects(id, data) values
    ('membership-explicit-project', '{"workspaceId":"ws-membership-explicit"}'::jsonb),
    ('membership-legacy-project', '{"workspaceId":"ws-membership-legacy"}'::jsonb);
end $workspace_membership$;

select pg_temp.expect_count('creator remains owner with an explicit roster', 'u-owner',
  $$select count(*) where private.lf_ws_role('ws-membership-explicit') = 'owner'$$, 1);
select pg_temp.expect_count('listed member without a role is a viewer', 'u-view',
  $$select count(*) where private.lf_ws_role('ws-membership-explicit') = 'viewer'$$, 1);
select pg_temp.expect_count('stale role beside explicit roster grants nothing', 'u-ghost',
  $$select count(*) where private.lf_ws_role('ws-membership-explicit') is null$$, 1);
select pg_temp.expect_count('additional owner is owner despite not being listed', 'u-admin',
  $$select count(*) where private.lf_ws_role('ws-membership-explicit') = 'owner'$$, 1);
select pg_temp.expect_count('legacy role remains the fallback without members', 'u-legacy',
  $$select count(*) where private.lf_ws_role('ws-membership-legacy') = 'accountant'$$, 1);
select pg_temp.expect_count('explicit viewer can read a workspace row', 'u-view',
  $$select count(*) from public.projects where id = 'membership-explicit-project'$$, 1);
select pg_temp.expect_count('stale role cannot read a workspace row', 'u-ghost',
  $$select count(*) from public.projects where id = 'membership-explicit-project'$$, 0);
select pg_temp.expect_count('additional owner can read a workspace row', 'u-admin',
  $$select count(*) from public.projects where id = 'membership-explicit-project'$$, 1);
select pg_temp.expect_count('legacy role can read a workspace row', 'u-legacy',
  $$select count(*) from public.projects where id = 'membership-legacy-project'$$, 1);
select pg_temp.expect_count('outsider cannot read either workspace row', 'u-out',
  $$select count(*) from public.projects where id in ('membership-explicit-project', 'membership-legacy-project')$$, 0);

-- F-0 (AI #21): typed columns on transaction_lines, the database checks on new writes, and the preflight
-- that reports old rows without changing them. The sandbox overlay carries the same columns.
do $f0_lines$
declare
  ws constant text := 'ws-f0-lines';
  ent constant text := 'ws-f0-lines-entity';
  got_company text;
  got_currency text;
  got_rate text;
  got_base bigint;
  got_base2 bigint;
  hit_count int;
  before_rows jsonb;
  after_rows jsonb;
  bad_currency text;
begin
  perform set_config('request.jwt.claims', '', true);
  insert into public.workspaces (id, data) values (
    ws, jsonb_build_object('uid', 'u-f0', 'name', 'F-0 Lines', 'currency', 'JPY',
      'dimensions', jsonb_build_array(jsonb_build_object('id', 'entity', 'name', 'Entity', 'isWorld', true)))
  );
  if not exists (select 1 from pg_indexes where schemaname = 'public' and tablename = 'transaction_lines' and indexname = 'transaction_lines_ws_postable_company_date_idx') then
    raise exception 'FAIL F-0: typed company/date index is missing';
  end if;

  -- EUR 10.00 at 150 in JPY books = 1500 yen; company from the renamed isWorld axis entity.
  insert into public.transactions (id, data) values (
    ent,
    jsonb_build_object('workspaceId', ws, 'date', '2026-12-01', 'status', 'completed', 'currency', 'EUR', 'exchangeRate', 150,
      'dimensions', jsonb_build_object('entity', 'Northfield'),
      'lines', jsonb_build_array(
        jsonb_build_object('accountId', 'a-exp', 'amountCents', 1000),
        jsonb_build_object('accountId', 'a-bank', 'amountCents', -1000)))
  );
  select company_id, currency, exchange_rate::text, base_amount_cents
    into got_company, got_currency, got_rate, got_base
    from public.transaction_lines where workspace_id = ws and transaction_id = ent and line_idx = 0;
  if got_company is distinct from 'Northfield' or got_currency is distinct from 'EUR' or got_rate is distinct from '150' or got_base is distinct from 1500 then
    raise exception 'FAIL F-0: typed columns wrong: company=% currency=% rate=% base=%', got_company, got_currency, got_rate, got_base;
  end if;
  select base_amount_cents into got_base2 from public.transaction_lines where workspace_id = ws and transaction_id = ent and line_idx = 1;
  if got_base2 is distinct from -1500 then
    raise exception 'FAIL F-0: other side should be -1500, got %', got_base2;
  end if;

  -- A new row with a day off the calendar, an unknown or placeholder currency, or a non-positive rate is refused.
  begin
    insert into public.transactions (id, data) values ('ws-f0-lines-bad-date',
      jsonb_build_object('workspaceId', ws, 'date', '2026-02-31', 'status', 'draft', 'lines',
        jsonb_build_array(jsonb_build_object('accountId', 'a', 'amountCents', 100), jsonb_build_object('accountId', 'b', 'amountCents', -100))));
    raise exception 'FAIL F-0: an impossible day was projected';
  exception when check_violation then null;
  end;
  foreach bad_currency in array array['ZZZ', 'XXX', 'XTS'] loop
    begin
      insert into public.transactions (id, data) values ('ws-f0-lines-bad-' || lower(bad_currency),
        jsonb_build_object('workspaceId', ws, 'date', '2026-12-02', 'status', 'draft', 'currency', bad_currency, 'lines',
          jsonb_build_array(jsonb_build_object('accountId', 'a', 'amountCents', 100), jsonb_build_object('accountId', 'b', 'amountCents', -100))));
      raise exception 'FAIL F-0: placeholder currency % was projected', bad_currency;
    exception when check_violation then null;
    end;
  end loop;
  begin
    insert into public.transaction_lines (workspace_id, transaction_id, line_idx, book_date, is_postable, account_id, amount_cents, base_amount_cents, dimensions, company_id, currency, exchange_rate)
    values (ws, 'ws-f0-lines-bad-rate', 0, '2026-12-02', false, 'a', 0, 0, '{}'::jsonb, null, 'USD', 0);
    raise exception 'FAIL F-0: a non-positive exchange rate was stored';
  exception when check_violation then null;
  end;
  begin
    insert into public.transaction_lines (workspace_id, transaction_id, line_idx, book_date, is_postable, account_id, amount_cents, base_amount_cents, dimensions, company_id, currency, exchange_rate)
    values (ws, 'ws-f0-lines-bad-lower', 0, '2026-12-02', false, 'a', 0, 0, '{}'::jsonb, null, 'usd', 1);
    raise exception 'FAIL F-0: a lowercase currency was stored';
  exception when check_violation then null;
  end;

  -- Balance at commit entry: a posted unbalanced projection is refused, naming the entry and difference.
  perform set_config('lf.allow_corrupt_fixture', 'on', true);
  begin
    insert into public.transactions (id, data) values ('ws-f0-lines-unbalanced',
      jsonb_build_object('workspaceId', ws, 'date', '2026-12-03', 'status', 'completed', 'lines',
        jsonb_build_array(jsonb_build_object('accountId', 'a', 'amountCents', 100), jsonb_build_object('accountId', 'b', 'amountCents', -99))));
    set constraints all immediate;
    raise exception 'FAIL F-0: an unbalanced posted entry was accepted';
  exception when check_violation then
    if sqlerrm not like 'Ledger lines for transaction ws-f0-lines-unbalanced do not balance: amount_cents sum is 1%' then raise; end if;
  end;
  set constraints all deferred;
  -- A draft may be unbalanced at commit entry.
  insert into public.transactions (id, data) values ('ws-f0-lines-draft',
    jsonb_build_object('workspaceId', ws, 'date', '2026-12-03', 'status', 'draft', 'lines',
      jsonb_build_array(jsonb_build_object('accountId', 'a', 'amountCents', 100), jsonb_build_object('accountId', 'b', 'amountCents', -99))));
  set constraints all immediate;
  set constraints all deferred;
  delete from public.transactions where id = 'ws-f0-lines-draft';
  perform set_config('lf.allow_corrupt_fixture', '', true);
  set constraints all immediate;
  set constraints all deferred;

  -- Preflight finds planted old bad rows and changes none of them. Constraints are dropped
  -- only inside this rolled-back test transaction so the bad rows can exist at all.
  alter table public.transaction_lines
    drop constraint transaction_lines_book_date_real,
    drop constraint transaction_lines_currency_known,
    drop constraint transaction_lines_exchange_rate_positive,
    drop constraint transaction_lines_company_not_blank;
  insert into public.transaction_lines (workspace_id, transaction_id, line_idx, book_date, is_postable, account_id, amount_cents, base_amount_cents, dimensions, company_id, currency, exchange_rate) values
    (ws, 'f0-pre-date', 0, '2026-02-31', false, 'a', 0, 0, '{}'::jsonb, null, 'USD', 1),
    (ws, 'f0-pre-ccy', 0, '2026-12-04', false, 'a', 0, 0, '{}'::jsonb, null, 'ZZZ', 1),
    (ws, 'f0-pre-rate', 0, '2026-12-04', false, 'a', 0, 0, '{}'::jsonb, null, 'USD', 0),
    (ws, 'f0-pre-company', 0, '2026-12-04', false, 'a', 0, 0, '{}'::jsonb, '', 'USD', 1),
    (ws, 'f0-pre-unbal', 0, '2026-12-04', true, 'a', 100, 100, '{}'::jsonb, null, 'USD', 1),
    (ws, 'f0-pre-unbal', 1, '2026-12-04', true, 'b', -99, -99, '{}'::jsonb, null, 'USD', 1);
  select jsonb_agg(to_jsonb(l) order by l.transaction_id, l.line_idx) into before_rows
    from public.transaction_lines l where l.workspace_id = ws and l.transaction_id like 'f0-pre-%';
  select count(*) into hit_count from public.lf_f0_preflight() p
   where p.workspace_id = ws and p.transaction_id like 'f0-pre-%';
  select jsonb_agg(to_jsonb(l) order by l.transaction_id, l.line_idx) into after_rows
    from public.transaction_lines l where l.workspace_id = ws and l.transaction_id like 'f0-pre-%';
  if hit_count <> 5 then
    raise exception 'FAIL F-0: preflight should report 5 issues on planted rows, got %', hit_count;
  end if;
  if (select array_agg(distinct p.issue order by p.issue) from public.lf_f0_preflight() p
      where p.workspace_id = ws and p.transaction_id like 'f0-pre-%')
     is distinct from array['blank_company', 'invalid_date', 'invalid_exchange_rate', 'unbalanced', 'unknown_currency'] then
    raise exception 'FAIL F-0: preflight issue set is wrong';
  end if;
  if before_rows is distinct from after_rows then
    raise exception 'FAIL F-0: preflight changed the rows it reported';
  end if;
end $f0_lines$;

select 'ALL RLS TESTS PASSED' as result;

rollback;

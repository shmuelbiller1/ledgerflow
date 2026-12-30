/**
 * #1029: a view-only member reads vendors without full bank account numbers. The database decides (RLS and the
 * `vendorDirectory` view); the browser asks the right one of the two.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import express from 'express';
import fs from 'node:fs';
import pg from 'pg';
import { asPgBrowser } from './helpers/pgWriteBoundary';
import { getDoc, getDocs, collection, doc, getFirestore, query, where } from '../lib/db/firestore';
import { readForRole, registerViewOnly } from '../lib/db/viewOnlyReads';
import { isViewOnlyMember } from '../lib/guestActor';
import { useAuthStore } from '../stores/useAuthStore';
import { vendorUpdateInput } from '../server/commands/vendors';
import { Firestore } from '../server/db/pgFirestore';
import { createBalanceRouter } from '../server/routes/balanceRoutes';

const NUMBER = 'GB82 WEST 1234 5698 7654 32';

test('the database gives a view-only member the last four characters, and writers the number', { skip: !process.env.LF_TEST_DATABASE_URL && 'needs LF_TEST_DATABASE_URL' }, async () => {
  const client = new pg.Client({ connectionString: process.env.LF_TEST_DATABASE_URL });
  await client.connect();
  const tag = `vbank_${randomBytes(5).toString('hex')}`;
  const people = { owner: `${tag}_o`, accountant: `${tag}_a`, bookkeeper: `${tag}_b`, viewer: `${tag}_v`, oldRole: `${tag}_x`, outsider: `${tag}_z` };
  const vendor = (id: string, data: Record<string, unknown>) => client.query('insert into public.vendors (id,data) values ($1,$2)', [id, { workspaceId: tag, name: id, ...data }]);
  const read = (uid: string, table: string, id: string) => asPgBrowser(client, uid, async () =>
    (await client.query(`select data from public."${table}" where workspace_id = $1 and id = $2`, [tag, id])).rows[0]?.data);
  try {
    await client.query('insert into public.workspaces (id,data) values ($1,$2)', [tag, { uid: people.owner, name: 'Print shop', roles: {
      [people.owner]: 'owner', [people.accountant]: 'accountant', [people.bookkeeper]: 'bookkeeper', [people.viewer]: 'viewer', [people.oldRole]: 'admin' } }]);
    await vendor(`${tag}_1`, { email: 'pay@paper.example', taxId: '12-3456789', taxNumber: 'A-1234', bankDetails: { accountName: 'Paper Co', accountNumber: NUMBER, routingCode: 'WESTGB2L' },
      metadata: { terms: 'Net 30', vatNumber: 'GB123456780', taxid: '12-3456789', taxnumber: '99-8877665', accountnumber: NUMBER, bankaccount: NUMBER, ein: 987654321, 'Tax ID': { odd: 1 }, vat_reg_no: '', taxPlace: { country: 'GB' }, bankAccount: NUMBER, IBAN: NUMBER, account_number: NUMBER, nested: { ok: 1 },
        customFields: { transitTime: 3, taxRateCode: 'standard', transitNumber: '021000021', bankTransit: '021000021' }, tax: { number: '12-3456789' } } });
    await vendor(`${tag}_2`, { bankDetails: { accountName: 'Short', accountNumber: '12-34 5' } });
    await vendor(`${tag}_3`, {});

    for (const uid of [people.owner, people.accountant, people.bookkeeper]) {
      assert.equal((await read(uid, 'vendors', `${tag}_1`)).bankDetails.accountNumber, NUMBER);
    }
    for (const uid of [people.viewer, people.oldRole]) {
      assert.equal(await read(uid, 'vendors', `${tag}_1`), undefined, 'the full row is not readable');
      const seen = await read(uid, 'vendorDirectory', `${tag}_1`);
      assert.deepEqual(seen.bankDetails, { accountName: 'Paper Co', accountNumberEnding: '5432', routingCode: 'WESTGB2L' });
      assert.deepEqual(seen.metadata, { terms: 'Net 30', vatNumber: '••••6780', taxid: '••••6789', taxnumber: '••••7665', ein: '••••4321', 'Tax ID': '••••', vat_reg_no: '', taxPlace: { country: 'GB' }, nested: { ok: 1 },
        customFields: { transitTime: 3, taxRateCode: 'standard' }, tax: { number: '••••6789' } }, 'a transit time and a tax rate code are ordinary custom fields, while transit numbers and a nested tax number stay protected');
      assert.deepEqual([seen.taxId, seen.taxNumber], ['••••6789', '••••'], 'a short number would be given away by its last four');
      assert.equal(seen.email, 'pay@paper.example');
      assert.ok(!JSON.stringify(seen).includes('1234 5698'), 'the number is nowhere in the row');
      assert.deepEqual((await read(uid, 'vendorDirectory', `${tag}_2`)).bankDetails, { accountName: 'Short', accountNumberEnding: '' });
      assert.deepEqual(await read(uid, 'vendorDirectory', `${tag}_3`), { workspaceId: tag, name: `${tag}_3` });
    }
    assert.equal(await read(people.outsider, 'vendorDirectory', `${tag}_1`), undefined);

    for (const sql of [`delete from public."vendorDirectory" where id = '${tag}_1'`, `update public."vendorDirectory" set id = 'x' where id = '${tag}_1'`,
      `insert into public."vendorDirectory" (id) values ('${tag}_4')`]) {
      await assert.rejects(asPgBrowser(client, people.owner, () => client.query(sql)), { code: '42501' }, sql);
    }
    await assert.rejects(async () => {
      await client.query('begin');
      try { await client.query('set local role anon'); await client.query('select 1 from public."vendorDirectory"'); } finally { await client.query('rollback'); }
    }, { code: '42501' });

    // two-step sign-in is asked of the view as it is of the table
    await client.query(`update public.workspaces set data = data || '{"requireTwoStep":true}' where id = $1`, [tag]);
    assert.equal(await read(people.viewer, 'vendorDirectory', `${tag}_1`), undefined);
  } finally {
    await client.query('delete from public.vendors where workspace_id = $1', [tag]);
    await client.query('delete from public.workspaces where id = $1', [tag]);
    await client.end();
  }
});

test('the dashboard refresh answers any member without bank details or tax numbers, whatever the field is called', { skip: !process.env.LF_TEST_DATABASE_URL && 'needs LF_TEST_DATABASE_URL' }, async () => {
  const db = new Firestore({ connectionString: process.env.LF_TEST_DATABASE_URL });
  const tag = `vsnap_${randomBytes(5).toString('hex')}`;
  const app = express();
  app.use((req, _res, next) => { (req as unknown as { user: { uid: string } }).user = { uid: String(req.header('x-test-uid')) }; next(); });
  app.use('/balances', createBalanceRouter(db));
  const server = app.listen(0);
  try {
    await db.collection('workspaces').doc(tag).set({ uid: `${tag}_o`, name: 'Print shop', currency: 'USD', roles: { [`${tag}_v`]: 'viewer' } });
    await db.collection('vendors').doc(`${tag}_1`).set({ workspaceId: tag, name: 'Paper Co', balanceCents: 500, taxId: '12-3456789', taxNumber: '1', ein: '98-7654321', ssn: '987-65-4320',
      vatNumber: 'GB987654322', gstin: '98ABCDE7654F1Z5', companyNumber: '98765433', somethingNew: '98765434', bankDetails: { accountNumber: NUMBER }, metadata: { iban: NUMBER } });
    for (const uid of [`${tag}_v`, `${tag}_o`]) {
      const answer = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/balances/dashboard-snapshot?workspaceId=${tag}`, { headers: { 'x-test-uid': uid } });
      const text = await answer.text();
      assert.equal(answer.status, 200, text);
      assert.deepEqual(JSON.parse(text).values.vendors, [{ id: `${tag}_1`, workspaceId: tag, name: 'Paper Co', balanceCents: 500 }]);
      // four digits alone also turn up in a random id
      assert.ok(!text.includes('1234 5698'));
    }
  } finally {
    server.close();
    await db.pool.query('delete from public.vendors where workspace_id = $1', [tag]);
    await db.pool.query('delete from public.workspaces where id = $1', [tag]);
    await db.terminate();
  }
});

/** A database client that records which table was asked, and answers with `rows` or a "no such table" refusal. */
function fakeDb(missing: readonly string[] = []) {
  const asked: string[] = [];
  const db = getFirestore((() => ({
    from(table: string) {
      asked.push(table);
      const list = missing.includes(table) ? { data: null, error: { code: 'PGRST205', message: `Could not find the table ${table}` } } : { data: [{ id: 'v1', data: { name: table } }], error: null };
      const builder: Record<string, unknown> = {
        maybeSingle: async () => (list.error ? list : { data: list.data![0], error: null }),
        then: (ok: (value: unknown) => unknown, fail: (error: unknown) => unknown) => Promise.resolve(list).then(ok, fail),
      };
      for (const name of ['select', 'eq', 'order', 'range', 'not']) builder[name] = () => builder;
      return builder;
    },
  })) as never);
  return { db, asked };
}

function signIn(role: string | undefined) {
  useAuthStore.setState({
    user: { uid: 'p1' } as never, isGuest: false, currentWorkspaceId: 'w1',
    workspaces: role === undefined ? [] : [{ id: 'w1', uid: role === 'owner' ? 'p1' : 'someone', name: 'Print shop', roles: { p1: role } } as never],
  });
}

test('the browser reads the reduced list only for a view-only member', async () => {
  const before = useAuthStore.getState();
  try {
    for (const [role, table] of [['owner', 'vendors'], ['accountant', 'vendors'], ['bookkeeper', 'vendors'], [undefined, 'vendors'], ['viewer', 'vendorDirectory'], ['admin', 'vendorDirectory']] as const) {
      signIn(role);
      assert.equal(isViewOnlyMember(useAuthStore.getState()), table === 'vendorDirectory', String(role));
      const { db, asked } = fakeDb();
      await getDocs(query(collection(db, 'vendors'), where('workspaceId', '==', 'w1')));
      await getDoc(doc(db, 'vendors', 'v1'));
      await getDocs(query(collection(db, 'customers'), where('workspaceId', '==', 'w1')));
      assert.deepEqual(asked, [table, table, 'customers'], String(role));
    }
    // the app is live before the migration is applied: the table still answers
    signIn('viewer');
    const { db, asked } = fakeDb(['vendorDirectory']);
    assert.equal((await getDocs(query(collection(db, 'vendors'), where('workspaceId', '==', 'w1')))).docs.length, 1);
    assert.equal((await getDoc(doc(db, 'vendors', 'v1'))).exists(), true);
    assert.deepEqual(asked, ['vendorDirectory', 'vendors', 'vendorDirectory', 'vendors']);
  } finally {
    useAuthStore.setState(before, true);
  }
});

test('only a missing list falls back to the full table: a refusal stays a refusal', async () => {
  try {
    registerViewOnly(() => true);
    for (const [code, expected] of [['42501', ['vendorDirectory']], ['PGRST301', ['vendorDirectory']], ['42P01', ['vendorDirectory', 'vendors']]] as const) {
      const asked: string[] = [];
      const answer = await readForRole('vendors', async table => { asked.push(table); return { data: null, error: { code } }; });
      assert.deepEqual(asked, expected);
      assert.equal(answer.error.code, code);
    }
  } finally {
    registerViewOnly(() => isViewOnlyMember(useAuthStore.getState()));
  }
});

test('the reduced number can never be saved over the real one', () => {
  const save = (bankDetails: Record<string, string>) => vendorUpdateInput.safeParse({ id: 'v1', data: { bankDetails } }).success;
  assert.equal(save({ accountName: 'Paper Co', accountNumber: 'GB82WEST12345698765432' }), true);
  const saveTax = (taxId: string) => vendorUpdateInput.safeParse({ id: 'v1', data: { taxId } }).success;
  assert.deepEqual([saveTax('12-3456789'), saveTax('••••6789')], [true, false], 'nor a masked tax number');
  assert.equal(save({ accountName: 'Paper Co', accountNumberEnding: '5432', routingCode: 'X' }), false);
});

test('a changed role reads vendors again', () => {
  const source = fs.readFileSync('src/hooks/useLedgerData.ts', 'utf8');
  assert.match(source, /active\.current\.delete\('vendors'\);\s*\}, \[viewOnly\]\)/);
  assert.match(source, /\[userUid, currentWorkspaceId, asked, failed, viewOnly\]/);
});

test('the latest vendorDirectory masking migration recurses into nested objects and arrays and catches alternate bank/tax field names', () => {
  const files = fs.readdirSync('supabase/migrations').filter(f => f.endsWith('.sql')).sort();
  const latestFn = (name: string): string => {
    let body = '';
    const re = new RegExp(`create or replace function ${name.replace('.', '\\.')}[\\s\\S]*?\\$\\$;`, 'gi');
    for (const file of files) {
      const sql = fs.readFileSync(`supabase/migrations/${file}`, 'utf8');
      for (const m of sql.matchAll(re)) body = m[0];
    }
    return body;
  };

  const dirFn = latestFn('private.lf_vendor_directory_data');
  const walkFn = latestFn('private.lf_mask_vendor_json');
  const bankFn = latestFn('private.lf_is_bank_detail_field');
  const taxFn = latestFn('private.lf_is_tax_number_field');

  assert.match(dirFn, /private\.lf_mask_vendor_json/, 'lf_vendor_directory_data must delegate to recursive masking');
  assert.match(walkFn, /jsonb_array_elements/, 'recursive masking must traverse arrays');
  assert.match(walkFn, /jsonb_each/, 'recursive masking must traverse nested objects');
  assert.match(walkFn, /p_depth\s*>\s*32/, 'recursive masking must guard depth fail-closed');
  assert.ok(bankFn, 'private.lf_is_bank_detail_field must be defined');
  assert.ok(taxFn, 'private.lf_is_tax_number_field must be defined');

  const extractRegexes = (fnSql: string) =>
    [...fnSql.matchAll(/~\*\s*'((?:[^']|'')+)'/g)].map(m => new RegExp(m[1].replace(/''/g, "'"), 'i'));

  const normalize = (name: string) =>
    name
      .replace(/([A-Z]+)([A-Z][a-z])/g, '$1_$2')
      .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
      .replace(/[^a-zA-Z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .toLowerCase();

  const bankRes = extractRegexes(bankFn);
  const taxRes = extractRegexes(taxFn);
  assert.ok(bankRes.length > 0 && taxRes.length > 0);
  const isBank = (k: string) => bankRes.some(r => r.test(k) || r.test(normalize(k)));
  const isTax = (k: string) => taxRes.some(r => r.test(k) || r.test(normalize(k)));

  for (const field of [
    'bankAccount', 'bankaccount', 'IBAN', 'account_number', 'accountnumber', 'accountno', 'accountNo2',
    'acctNum', 'acctnum', 'primaryAcctNumber', 'routingNumber', 'routingnumber', 'sortCode', 'sortcode',
    'swiftCode', 'bic', 'aba', 'bsb', 'ifsc', 'clabe', 'transitNumber', 'transitnumber',
    'branchCode', 'branchcode', 'wireDetails', 'achRouting', 'directDeposit', 'directdeposit',
    'checkingAccount', 'savingsNumber', 'payoutAccount', 'clearingCode', 'institutionNo',
    'stripeConnectAccountId', 'paymentAccount', 'remittanceaccount', 'account_no', 'settlement_acct_num',
  ]) {
    assert.equal(isBank(field), true, `bank field should match: ${field} (${normalize(field)})`);
  }

  for (const field of [
    'taxId', 'taxid', 'taxNumber', 'taxnumber', 'taxno', 'vatNumber', 'vatnumber', 'vatid', 'gstnumber',
    'suppliertaxid', 'vendortaxnumber', 'businessnumber', 'companynumber', 'socialsecuritynumber', 'nationalid',
    'taxpayerid', 'ein', 'Tax ID', 'vat_reg_no', 'federalTaxId', 'us_ein',
    'w9Tin', 'osekMorshe', 'hetPe', 'taxRef', 'vatReference', 'fiscalCode', 'ustIdNr', 'partita_iva',
    'codiceFiscale', 'steuernummer', 'cnpj', 'rfc', 'companyRegNo', 'socialSecurityNumber',
    'tax_id', 'tax_details_number', 'vat_no',
  ]) {
    assert.equal(isTax(field), true, `tax field should match: ${field} (${normalize(field)})`);
  }

  for (const safe of [
    'terms', 'paymentTerms', 'taxPlace', 'tax_place_country', 'nested', 'ok', 'country',
    'defaultExpenseAccountId', 'accountName', 'name', 'email', 'is1099', 'taxExempt',
    'taxRate', 'taxCategory', 'workspaceId', 'vendorId', 'importBatchId', 'label',
  ]) {
    assert.equal(isBank(safe), false, `safe field must not match bank: ${safe} (${normalize(safe)})`);
    assert.equal(isTax(safe), false, `safe field must not match tax: ${safe} (${normalize(safe)})`);
  }
});

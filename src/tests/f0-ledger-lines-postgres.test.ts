/**
 * F-0 (AI #21) on real PostgreSQL: the typed columns on transaction_lines (company_id, currency, exchange_rate),
 * the database checks on new writes, the balance check at commit entry (foreign rounding, restore, currency
 * correction), the preflight that only reads, and the API lifecycle of a ledger line (create, edit, remove, undo,
 * an old record, a foreign-currency entry with and without a saved rate).
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, test } from 'node:test';
import pg from 'pg';
import { ISO_CURRENCY_REFERENCE } from '../lib/isoCurrencyReference';
import { startCompanies, type Companies, type Company, type Row } from './helpers/companyJourney';

const url = process.env.LF_TEST_DATABASE_URL;

describe('F-0 typed ledger lines (PostgreSQL)', { skip: !url && 'LF_TEST_DATABASE_URL not set' }, () => {
  let app: Companies;
  let c: Company;
  before(async () => {
    app = await startCompanies('f0-lines');
    c = await app.company({
      name: 'F0 Northfield Works', kinds: ['multi_brand_ecommerce'], currency: 'USD', timezone: 'UTC',
      labels: { world: { values: ['Northfield', 'Southfield'], ownBalance: true } },
      extraLabels: [{ id: 'world', name: 'Company', isWorld: true }],
    });
  });
  after(() => app?.stop());

  const linesOf = async (txId: string) => (await app.db.pool.query(
    `select line_idx, company_id, currency, exchange_rate::text as rate, amount_cents::int as amount,
            base_amount_cents::int as base, is_postable, book_date
       from public.transaction_lines where transaction_id = $1 order by line_idx`, [txId],
  )).rows as Array<Row>;
  const preflight = async (wsId: string) => (await app.db.pool.query(
    'select workspace_id, transaction_id, line_idx, issue, detail from public.lf_f0_preflight() where workspace_id = $1 order by issue, transaction_id', [wsId],
  )).rows as Array<Row>;
  const line = (code: string, amountCents: number, company = 'Northfield') => ({ accountId: c.account(code), amountCents, dimensions: { world: company } });

  test('the known-currency check matches the ISO reference: all 166 codes with a minor unit, no placeholders', async () => {
    const known = ISO_CURRENCY_REFERENCE.filter(currency => currency.minorUnitDigits !== null).map(currency => currency.code);
    assert.equal(known.length, 166);
    const { rows } = await app.db.pool.query(
      'select x.code, public.lf_is_known_currency(x.code) as ok from jsonb_to_recordset($1::jsonb) as x(code text)',
      [JSON.stringify([...known, 'XXX', 'XTS', 'ZZZ', 'USDX', '', 'US'].map(code => ({ code })))],
    ) as { rows: Array<{ code: string; ok: boolean }> };
    const verdict = new Map(rows.map(row => [row.code, row.ok]));
    for (const code of known) assert.equal(verdict.get(code), true, `${code} is a known currency`);
    for (const code of ['XXX', 'XTS', 'ZZZ', 'USDX', '', 'US']) assert.equal(verdict.get(code), false, `${JSON.stringify(code)} is not a known code`);
  });

  test('the company axis is the first isWorld axis (preferring world); an old book with no axes uses world; a list without one gives null', async () => {
    const cases: Array<[Row, string | null]> = [
      [{ dimensions: [{ id: 'entity', name: 'Entity', isWorld: true }] }, 'entity'],
      [{ dimensions: [{ id: 'world', name: 'Company', isWorld: true }, { id: 'entity', name: 'Entity', isWorld: true }] }, 'world'],
      [{ dimensions: [{ id: 'location', name: 'Location' }] }, null],
      [{}, 'world'],
      [{ dimensions: [] }, 'world'],
    ];
    for (const [wsData, expected] of cases) {
      const { rows } = await app.db.pool.query('select public.lf_company_axis_of($1::jsonb) as axis', [JSON.stringify(wsData)]) as { rows: Array<{ axis: string | null }> };
      assert.equal(rows[0].axis, expected, JSON.stringify(wsData));
    }
  });

  test('API create, edit and remove of a draft keeps the typed columns in step', async () => {
    const id = `${c.id}_f0-draft`;
    await c.run('journal.create', { transaction: {
      id, workspaceId: c.id, date: '2026-10-05', description: 'F0 draft', currency: 'USD', exchangeRate: 1, status: 'draft', type: 'actual',
      totalAmountCents: 100, lines: [line('5000', 100), line('1010', -100)],
    } });
    let rows = await linesOf(id);
    assert.equal(rows.length, 2);
    for (const row of rows) {
      assert.equal(row.company_id, 'Northfield');
      assert.equal(row.currency, 'USD');
      assert.equal(row.rate, '1');
      assert.equal(row.is_postable, false);
    }
    assert.deepEqual(rows.map(row => row.amount), [100, -100]);
    assert.deepEqual(rows.map(row => row.base), [100, -100]);

    const stored = (await c.rows('transactions')).find(entry => entry.id === id)!;
    await c.run('journal.edit', { id, transaction: {
      ...stored, id, description: 'F0 draft edited',
      lines: [{ accountId: c.account('5000'), amountCents: 140, dimensions: { world: 'Southfield' } }, { accountId: c.account('1010'), amountCents: -140, dimensions: { world: 'Southfield' } }],
    } });
    rows = await linesOf(id);
    assert.equal((await c.rows('transactions')).find(entry => entry.id === id)!.description, 'F0 draft edited');
    for (const row of rows) assert.equal(row.company_id, 'Southfield');
    assert.deepEqual(rows.map(row => row.amount), [140, -140]);
    assert.deepEqual(rows.map(row => row.base), [140, -140]);

    await c.run('journal.delete', { id });
    assert.deepEqual(await linesOf(id), []);
    assert.equal((await c.rows('transactions')).some(entry => entry.id === id), false);
  });

  test('API foreign-currency entry with a saved rate and a half-cent rounding: typed columns and undo', async () => {
    const id = `${c.id}_f0-fx`;
    // 0.05 EUR at 1.1 is 0.055 USD, which rounds to 0.06 on both sides.
    await c.run('journal.create', { transaction: {
      id, workspaceId: c.id, date: '2026-10-07', description: 'F0 foreign', currency: 'EUR', exchangeRate: 1.1, status: 'completed', type: 'actual',
      totalAmountCents: 5, lines: [line('5000', 5), line('1010', -5)],
    } });
    const rows = await linesOf(id);
    assert.deepEqual(rows.map(row => row.company_id), ['Northfield', 'Northfield']);
    assert.deepEqual(rows.map(row => row.currency), ['EUR', 'EUR']);
    assert.deepEqual(rows.map(row => row.rate), ['1.1', '1.1']);
    assert.deepEqual(rows.map(row => row.amount), [5, -5]);
    assert.deepEqual(rows.map(row => row.base), [6, -6]);
    assert.deepEqual(rows.map(row => row.is_postable), [true, true]);

    const reversed = await c.run('journal.reverse', { id, reversalDate: '2026-10-08', reason: 'entered twice' });
    const reversalId = String(reversed.reversal?.id ?? '');
    assert.ok(reversalId);
    const reversalRows = await linesOf(reversalId);
    assert.equal(reversalRows.length, 2);
    for (const row of reversalRows) {
      assert.equal(row.company_id, 'Northfield');
      assert.equal(row.currency, 'EUR');
      assert.equal(row.rate, '1.1');
      assert.equal(row.is_postable, true);
    }
    assert.equal(reversalRows.reduce((sum, row) => sum + row.amount, 0), 0);
    assert.equal(reversalRows.reduce((sum, row) => sum + row.base, 0), 0);
    assert.deepEqual(await preflight(c.id), []);
  });

  test('API foreign-currency entry with no saved rate is accepted at rate 1 and keeps both sums at zero', async () => {
    const id = `${c.id}_f0-norate`;
    // 10.00 EUR with no saved rate stays 10.00 in the books' steps; the database records rate 1.
    await c.run('journal.create', { transaction: {
      id, workspaceId: c.id, date: '2026-10-09', description: 'F0 foreign no rate', currency: 'EUR', status: 'completed', type: 'actual',
      totalAmountCents: 1000, lines: [line('5000', 1000), line('1010', -1000)],
    } });
    const rows = await linesOf(id);
    assert.deepEqual(rows.map(row => row.currency), ['EUR', 'EUR']);
    assert.deepEqual(rows.map(row => row.rate), ['1', '1']);
    assert.deepEqual(rows.map(row => row.base), [1000, -1000]);
    assert.equal(rows.reduce((sum, row) => sum + row.amount, 0), 0);
    assert.equal(rows.reduce((sum, row) => sum + row.base, 0), 0);
    assert.deepEqual(await preflight(c.id), []);
  });

  test('an old record (no currency, no rate) edits and reverses through the API', async () => {
    const id = `${c.id}_f0-old`;
    // As it stood before F-0: the entry names no currency and no rate; only its label map names the company.
    await app.db.pool.query('insert into public.transactions (id, data) values ($1, $2::jsonb)', [id, JSON.stringify({
      workspaceId: c.id, date: '2026-09-30', description: 'Old record', status: 'completed', type: 'actual', totalAmountCents: 700,
      lines: [
        { accountId: c.account('5000'), amountCents: 700, dimensions: { world: 'Southfield' } },
        { accountId: c.account('1010'), amountCents: -700, dimensions: { world: 'Southfield' } },
      ],
    })]);
    let rows = await linesOf(id);
    assert.deepEqual(rows.map(row => row.company_id), ['Southfield', 'Southfield']);
    assert.deepEqual(rows.map(row => row.currency), ['USD', 'USD']);
    assert.deepEqual(rows.map(row => row.rate), ['1', '1']);
    assert.deepEqual(rows.map(row => row.base), [700, -700]);
    assert.deepEqual(rows.map(row => row.book_date), ['2026-09-30', '2026-09-30']);

    await c.run('journal.edit', { id, partialUpdate: { notes: 'Old record checked' } });
    const edited = (await c.rows('transactions')).find(entry => entry.id === id)!;
    assert.equal(edited.notes, 'Old record checked');
    rows = await linesOf(id);
    assert.deepEqual(rows.map(row => row.company_id), ['Southfield', 'Southfield']);
    assert.deepEqual(rows.map(row => row.currency), ['USD', 'USD']);
    assert.deepEqual(rows.map(row => row.base), [700, -700]);

    const reversed = await c.run('journal.reverse', { id, reversalDate: '2026-10-10', reason: 'old record undo' });
    const reversalRows = await linesOf(String(reversed.reversal?.id ?? ''));
    assert.equal(reversalRows.length, 2);
    for (const row of reversalRows) {
      assert.equal(row.company_id, 'Southfield');
      assert.equal(row.currency, 'USD');
      assert.equal(row.rate, '1');
      assert.equal(row.is_postable, true);
    }
    assert.equal(reversalRows.reduce((sum, row) => sum + row.base, 0), 0);
    assert.deepEqual(await preflight(c.id), []);
  });

  test('currency correction keeps every number, renames the typed currency, and leaves the balance at zero', async () => {
    const books = await app.company({
      name: 'F0 Currency Correction', kinds: ['multi_brand_ecommerce'], currency: 'USD', timezone: 'UTC',
      labels: { world: { values: ['Northfield'], ownBalance: true } },
      extraLabels: [{ id: 'world', name: 'Company', isWorld: true }],
    });
    const created = await books.run('journal.create', { transaction: {
      id: `${books.id}_f0-named`, workspaceId: books.id, date: '2026-10-01', description: 'Named in dollars', currency: 'USD', exchangeRate: 1,
      status: 'completed', type: 'actual', totalAmountCents: 500,
      lines: [{ accountId: books.account('5000'), amountCents: 500 }, { accountId: books.account('1010'), amountCents: -500 }],
    } });
    const namedId = String(created.transaction?.id ?? created.id ?? `${books.id}_f0-named`);
    const oldId = `${books.id}_f0-old-usd`;
    await app.db.pool.query('insert into public.transactions (id, data) values ($1, $2::jsonb)', [oldId, JSON.stringify({
      workspaceId: books.id, date: '2026-10-02', description: 'Old dollars', status: 'completed', type: 'actual', totalAmountCents: 300,
      lines: [{ accountId: books.account('5000'), amountCents: 300 }, { accountId: books.account('1010'), amountCents: -300 }],
    })]);
    await books.run('workspace.correctcurrency', { from: 'USD', to: 'EUR' });
    for (const id of [namedId, oldId]) {
      const rows = (await app.db.pool.query(
        'select currency, exchange_rate::text as rate, amount_cents::int as amount, base_amount_cents::int as base from public.transaction_lines where transaction_id = $1 order by line_idx', [id],
      )).rows as Array<Row>;
      assert.equal(rows.length, 2);
      for (const row of rows) {
        assert.equal(row.currency, 'EUR');
        assert.equal(row.rate, '1');
      }
      assert.equal(rows.reduce((sum, row) => sum + row.amount, 0), 0);
      assert.equal(rows.reduce((sum, row) => sum + row.base, 0), 0);
    }
    assert.deepEqual(await preflight(books.id), []);
  });

  test('restore rebuild populates the typed columns and refuses an unbalanced posted entry at commit entry', async () => {
    const client = new pg.Client({ connectionString: url });
    await client.connect();
    try {
      // A balanced old-style book: rebuild writes the typed columns and passes the balance check.
      const good = `f0-restore-good-${randomUUID()}`;
      await client.query('begin');
      await client.query('insert into public.workspaces (id, data) values ($1, $2::jsonb)', [good, JSON.stringify({
        uid: 'owner', name: 'Restore Good', currency: 'USD', dimensions: [{ id: 'world', name: 'Company', isWorld: true }],
      })]);
      await client.query('insert into public.transactions (id, data) values ($1, $2::jsonb)', [`${good}-t1`, JSON.stringify({
        workspaceId: good, date: '2026-11-01', description: 'Old entry', status: 'completed', type: 'actual',
        lines: [{ accountId: 'a', amountCents: 900, dimensions: { world: 'Northfield' } }, { accountId: 'b', amountCents: -900, dimensions: { world: 'Northfield' } }],
      })]);
      await client.query('delete from public.transaction_lines where workspace_id = $1', [good]);
      const rebuilt = await client.query('select public.lf_rebuild_workspace_transaction_lines($1) as n', [good]) as { rows: Array<{ n: string }> };
      assert.equal(Number(rebuilt.rows[0].n), 2);
      await client.query('set constraints all immediate');
      const restored = await client.query(
        'select company_id, currency, exchange_rate::text as rate, base_amount_cents::int as base from public.transaction_lines where workspace_id = $1 order by line_idx', [good],
      ) as { rows: Array<Row> };
      assert.deepEqual(restored.rows.map(row => row.company_id), ['Northfield', 'Northfield']);
      assert.deepEqual(restored.rows.map(row => row.currency), ['USD', 'USD']);
      assert.deepEqual(restored.rows.map(row => row.rate), ['1', '1']);
      assert.deepEqual(restored.rows.map(row => row.base), [900, -900]);
      await client.query('rollback');

      // A corrupt old posted book: the rebuild is refused by the deferred balance check.
      const bad = `f0-restore-bad-${randomUUID()}`;
      await client.query('begin');
      await client.query('alter table public.transactions disable trigger user');
      await client.query('insert into public.workspaces (id, data) values ($1, $2::jsonb)', [bad, JSON.stringify({ uid: 'owner', currency: 'USD' })]);
      await client.query('insert into public.transactions (id, data) values ($1, $2::jsonb)', [`${bad}-t1`, JSON.stringify({
        workspaceId: bad, date: '2026-11-01', description: 'Corrupt old entry', status: 'completed', type: 'actual', currency: 'USD',
        lines: [{ accountId: 'a', amountCents: 100 }, { accountId: 'b', amountCents: -99 }],
      })]);
      await client.query('alter table public.transactions enable trigger user');
      await client.query('select public.lf_rebuild_workspace_transaction_lines($1)', [bad]);
      await assert.rejects(
        client.query('set constraints all immediate'),
        (error: unknown) => (error as { code?: string; message?: string }).code === '23514' && /do not balance/.test(String((error as { message?: string }).message)),
      );
      await client.query('rollback');
    } finally {
      await client.end();
    }
  });
});

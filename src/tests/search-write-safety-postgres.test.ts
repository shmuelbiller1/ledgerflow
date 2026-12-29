/**
 * Search text is worked out on every save. Every one of the 19 searchable tables must keep saving a
 * normal row, a foreign-currency row and a row with unreadable values. A foreign entry total comes
 * from its own currency lines, never from the books' currency or a default dollar.
 */
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { Firestore } from '../server/db/pgFirestore';
import { SEARCH_COLLECTIONS } from '../areas/search/server/searchFields';

describe('search write safety on real tables', { skip: !process.env.LF_TEST_DATABASE_URL && 'LF_TEST_DATABASE_URL not set' }, () => {
  const ws = `search-safety-${process.pid}-${Date.now()}`;
  let db: Firestore;

  before(async () => {
    db = new Firestore({ connectionString: process.env.LF_TEST_DATABASE_URL, max: 2 });
    await db.pool.query(
      `insert into public.workspaces (id, data) values ($1, jsonb_build_object('id', $1::text, 'uid', 'safety-owner', 'name', 'Search safety', 'requireTwoStep', false, 'roles', '{}'::jsonb))`,
      [ws],
    );
  });

  after(async () => {
    await db.pool.query('delete from public.workspaces where id = $1', [ws]);
    await db.terminate();
  });

  test('every table saves normal, foreign-currency and strange rows without the search text stopping a save', async () => {
    const amountField: Record<string, string> = {
      invoices: 'totalAmountCents', bills: 'totalAmountCents', estimates: 'totalAmountCents',
      purchaseOrders: 'totalAmountCents', creditNotes: 'amountCents', vendorCredits: 'amountCents',
      payments: 'amountCents', customers: 'balanceCents', vendors: 'balanceCents',
      transactions: 'totalAmountCents', journalEntries: 'totalAmountCents', projects: 'budgetCents',
      inventory: 'unitCostCents', chartAccounts: 'balanceCents', recurring: 'amountCents',
      employees: 'salaryCents', deals: 'expectedAmountCents',
    };
    const lineTables = new Set([
      'invoices', 'bills', 'estimates', 'purchaseOrders', 'creditNotes', 'vendorCredits',
      'transactions', 'journalEntries', 'payments',
    ]);
    const inserted = new Map<string, string[]>();
    try {
      for (const collection of SEARCH_COLLECTIONS) {
        const amountKey = amountField[collection];
        const base = (label: string) => ({
          workspaceId: ws, status: 'draft', name: `savetest ${label} ${collection}`,
          title: `savetest ${label} ${collection}`, number: `SAVE-${label}-${collection}`,
          description: `savetest ${label} ${collection}`,
          ...(collection === 'customers' || collection === 'vendors' || collection === 'leads' ? { phone: '+1 555 0188' } : {}),
        });
        const normal = {
          ...base('normal'), currency: 'USD', ...(amountKey ? { [amountKey]: 12345 } : {}),
          ...(lineTables.has(collection) ? {
            lines: [{ description: 'normal line', amountCents: 12345 }, { description: 'normal reversal', amountCents: -12345 }],
            items: [{ description: 'normal item', amountCents: 12345 }],
          } : {}),
        };
        const foreign = {
          ...base('foreign'), currency: 'ILS', ...(amountKey ? { [amountKey]: 450000 } : {}),
          ...(lineTables.has(collection) ? {
            lines: [{ description: 'foreign line', amountCents: 450000 }, { description: 'foreign reversal', amountCents: -450000 }],
            items: [{ description: 'foreign item', amountCents: 450000 }],
          } : {}),
        };
        const strange = {
          ...base('strange'), currency: 'USD',
          amountCents: 'not a number', totalAmountCents: 'not a number', balanceCents: 'not a number',
          budgetCents: 'not a number', unitCostCents: 'not a number', salaryCents: 'not a number',
          expectedAmountCents: 'not a number', quantity: 'many', lines: null,
          items: [{ description: 'strange item', quantity: 'many', amountCents: 1e30 }],
        };
        const ids = [
          `${ws}-savetest-${collection}-normal`,
          `${ws}-savetest-${collection}-foreign`,
          `${ws}-savetest-${collection}-strange`,
        ];
        inserted.set(collection, ids);
        const rows = [normal, foreign, strange];
        for (let i = 0; i < rows.length; i += 1) {
          await db.pool.query(
            `insert into public.${JSON.stringify(collection)} (id, data) values ($1, $2::jsonb) on conflict (id) do update set data = excluded.data`,
            [ids[i], JSON.stringify(rows[i])],
          );
        }
        const saved = await db.pool.query(
          `select id, search_text from public.${JSON.stringify(collection)} where id = any($1::text[])`, [ids],
        );
        assert.equal(saved.rows.length, 3, `${collection}: all three rows saved`);
        for (const row of saved.rows) assert.equal(typeof row.search_text, 'string', `${collection}: search_text exists after a save`);
        const normalText = String(saved.rows.find(row => row.id === ids[0])?.search_text ?? '');
        assert.match(normalText, new RegExp(`savetest normal ${collection.toLowerCase()}`), `${collection}: normal text is searchable`);
        const foreignText = String(saved.rows.find(row => row.id === ids[1])?.search_text ?? '');
        assert.match(foreignText, /savetest foreign/, `${collection}: foreign currency row is searchable`);
        const strangeText = String(saved.rows.find(row => row.id === ids[2])?.search_text ?? '');
        assert.match(strangeText, /savetest strange/, `${collection}: strange row saved with readable text`);
        if (collection === 'customers' || collection === 'vendors' || collection === 'leads') {
          assert.match(normalText, /15550188/, `${collection}: compact phone digits are in search_text`);
        }
      }
    } finally {
      for (const [collection, ids] of inserted) {
        try { await db.pool.query(`delete from public.${JSON.stringify(collection)} where id = any($1::text[])`, [ids]); } catch { /* best effort */ }
      }
    }
  });

  test('a foreign entry total is its positive lines in its own currency, without reading the workspace', async () => {
    const entry = { currency: 'USD', totalAmountCents: 13000, lines: [{ amountCents: 20000 }, { amountCents: -20000 }] };
    const result = await db.pool.query(
      "select public.lf_search_text('transactions', $1::jsonb) as text, public.lf_search_amounts('transactions', $1::jsonb) as amounts",
      [JSON.stringify(entry)],
    );
    assert.match(String(result.rows[0]?.amounts), /200\.00/, 'entry total is the sum of positive lines in its own currency');
    assert.doesNotMatch(String(result.rows[0]?.amounts), /130\.00/, 'books-currency total is not used when lines exist');
    const emptyLines = await db.pool.query(
      "select public.lf_search_amounts('transactions', $1::jsonb) as amounts",
      [JSON.stringify({ currency: 'USD', totalAmountCents: 13000, lines: [] })],
    );
    assert.match(String(emptyLines.rows[0]?.amounts), /130\.00/, 'totalAmountCents is used only when there are no lines');
    const nullLines = await db.pool.query(
      "select public.lf_search_amounts('transactions', $1::jsonb) as amounts",
      [JSON.stringify({ currency: 'USD', totalAmountCents: 13000, lines: null })],
    );
    assert.match(String(nullLines.rows[0]?.amounts), /130\.00/, 'null lines also use totalAmountCents');
  });
});

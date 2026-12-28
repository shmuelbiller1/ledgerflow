/**
 * AI #2's note (2 Dec): `tax.file` built a US state return from the raw documents, while the Tax returns screen
 * first puts each one in dollars (prepareUsSalesTaxReturn). On books not kept in USD, filing then counted a
 * euro sale as if its cents were dollars, and applied a dollar invoice's rate to the books as if it were a rate
 * to dollars. By hand, one Texas permit, one Austin sale of 1,000.00 net + 82.50 tax:
 * - USD books, a USD invoice: filed as 1,000.00 gross, 82.50 tax (as before);
 * - EUR books, the same invoice in USD with its rate to euros (0.92): still 1,000.00 and 82.50, never 920.00 / 75.90;
 * - EUR books, an invoice in EUR: refused, it cannot be put in dollars (no rate to USD) — never filed as 82.50 dollars;
 * - books with no currency: refused, the dollars cannot be worked out.
 */
import test, { after, before, describe } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'crypto';
import type { TaxProfiles } from '../areas/tax/domain/tax/profile';

const url = process.env.LF_TEST_DATABASE_URL;
const PERMIT = 'sales_tax:US-TX:3200';
const profiles = {
  labels: { 'world:tx': { place: { country: 'US', state: 'TX' }, registrations: [{ kind: 'sales_tax', number: '3200', place: { country: 'US', state: 'TX' } }] } },
} as TaxProfiles;
const invoice = (extra: Record<string, unknown>) => ({
  date: '2026-08-10', status: 'sent', taxVersion: 2, amountCents: 108_250, taxAmountCents: 8_250, customerId: 'austin',
  dimensions: { world: 'tx' }, taxTreatment: 'standard', taxBreakdown: [{ name: 'Texas state sales tax', rate: 0, taxCents: 8_250 }], ...extra,
});

describe('Filing a US sales-tax return is in dollars (database)', { skip: !url && 'LF_TEST_DATABASE_URL not set' }, () => {
  const run = crypto.randomBytes(4).toString('hex');
  const made: string[] = [];
  let db: import('../server/db/pgFirestore').Firestore;
  let svc: typeof import('../areas/tax/server/taxReturnService');
  before(async () => {
    process.env.DATABASE_URL = url;
    db = (await import('../server/db/firestore')).getDb() as never;
    svc = await import('../areas/tax/server/taxReturnService');
  });
  after(async () => {
    for (const ws of made) {
      for (const table of ['invoices', 'customers', 'taxReturns', 'auditLogs', 'workspaces']) await db.pool.query(`delete from public."${table}" where workspace_id = $1 or id = $1`, [ws]);
    }
    await db.terminate();
  });
  const books = async (name: string, currency: string | undefined, sale: Record<string, unknown>) => {
    const ws = `ws_usfile_${name}_${run}`;
    made.push(ws);
    await db.collection('workspaces').doc(ws).set({ uid: 'o', name, ...(currency ? { currency } : {}), members: ['o'], taxProfiles: profiles, dimensions: [{ id: 'world', isWorld: true, name: 'Entity' }] });
    await db.collection('customers').doc(`${ws}_austin`).set({ workspaceId: ws, name: 'Austin Co', metadata: { taxPlace: { country: 'US', state: 'TX', city: 'Austin' } } });
    await db.collection('invoices').doc(`${ws}_i1`).set({ ...invoice(sale), customerId: `${ws}_austin`, workspaceId: ws });
    return (registration = PERMIT) => svc.fileTaxReturn(db as never, { workspaceId: ws, uid: 'o', startDate: '2026-07-01', endDate: '2026-09-30', registration });
  };
  const box = (filed: { boxes: Array<{ key: string; cents: number }> }, key: string) => filed.boxes.find(b => b.key === key)?.cents;

  test('USD books, a USD sale: 1,000.00 gross and 82.50 tax', async () => {
    const filed = await (await books('usd', 'USD', { currency: 'USD' }))();
    assert.deepEqual([box(filed, '6'), box(filed, '1'), filed.documentCount], [100_000, 8_250, 1]);
  });

  test("EUR books, a USD sale with its rate to euros: the dollars as invoiced, the rate is not applied", async () => {
    const filed = await (await books('eurusd', 'EUR', { currency: 'USD', exchangeRate: 0.92 }))();
    assert.deepEqual([box(filed, '6'), box(filed, '1')], [100_000, 8_250]);
  });

  test('EUR books, a EUR sale: refused, never filed as dollars', async () => {
    const file = await books('eur', 'EUR', { currency: 'EUR', exchangeRate: 1 });
    await assert.rejects(file(), (e: Error & { status?: number }) => e.status === 409 && /1 sale in this return cannot be put in US dollars \(books in EUR/.test(e.message));
    assert.equal((await svc.listTaxReturns(db as never, `ws_usfile_eur_${run}`)).length, 0, 'nothing was filed');
  });

  test('books with no currency: refused', async () => {
    const file = await books('none', undefined, { currency: 'USD' });
    await assert.rejects(file(), (e: Error & { status?: number }) => e.status === 409 && /Set the books' currency/.test(e.message));
  });
});

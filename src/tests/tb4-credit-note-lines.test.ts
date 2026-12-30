/**
 * TB-4: a credit note must land on the line or labels it belongs to. It must not spread over every line of the
 * credited invoice by guesswork.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { postCreditNoteLedger } from '../services/ledgerPost/creditPosting';
import { checkCreditNoteSource } from '../server/commands/documents';
import { creditInvoiceLineId, creditNoteSourceProblem } from '../areas/accounting/domain/creditSource';
import { scopeTaxReturnDocuments } from '../lib/reportLabelScope';
import { MemoryDb } from './helpers/commandTestUtils';
import type { LedgerPostContext } from '../services/ledgerPost/postingCore';
import type { ChartAccount, CreditNote, Invoice, Transaction, Workspace } from '../types';

const ws = 'w1';
const account = (id: string, name: string, type: string, category: string) => ({ id, name, type, category, workspaceId: ws }) as ChartAccount;
const accounts = [
  account('sales', 'Sales', 'income', 'Revenue'),
  account('ar', 'Accounts Receivable', 'asset', 'Receivables'),
];
const invoice = {
  id: 'i1', workspaceId: ws, currency: 'USD',
  items: [
    { id: 'a', description: 'Project A fee', quantity: 1, amountCents: 9_999, accountId: 'sales', dimensions: { project: 'A' } },
    { id: 'b', description: 'Project B fee', quantity: 1, amountCents: 9_250, accountId: 'sales', dimensions: { project: 'B' } },
  ],
} as unknown as Invoice;

async function postedLines(data: Partial<CreditNote>, source: { invoice?: Invoice; currency?: string } = {}) {
  const currency = source.currency || 'USD';
  const context: LedgerPostContext = {
    accounts, transactions: [], invoices: [source.invoice || invoice],
    workspaces: [{ id: ws, currency } as unknown as Workspace], today: '2026-09-30', capture: [],
  };
  await postCreditNoteLedger('cn1', data, ws, 'u1', undefined, context);
  return context.capture!.flatMap(c => c.txs as Transaction[])[0].lines;
}

test('TB-4: a credit that names its invoice line lands only on that line labels', async () => {
  const lines = await postedLines({ invoiceId: 'i1', invoiceLineId: 'b', date: '2026-09-20', status: 'open', currency: 'USD', amountCents: 9_250 } as Partial<CreditNote>);
  assert.ok(lines.some(line => line.dimensions?.project === 'B'));
  assert.equal(lines.some(line => line.dimensions?.project === 'A'), false, 'the other project must not take any of the credit');
  assert.equal(lines.filter(line => line.accountId === 'sales').reduce((sum, line) => sum + line.amountCents, 0), 9_250);
});

test('TB-4: a credit with its own lines uses their account and labels', async () => {
  const lines = await postedLines({
    invoiceId: 'i1', date: '2026-09-20', status: 'open', currency: 'USD', amountCents: 9_999,
    lines: [{ description: 'Refund Project A fee', amountCents: 9_999, accountId: 'sales', dimensions: { project: 'A' } }],
  } as Partial<CreditNote>);
  assert.ok(lines.some(line => line.dimensions?.project === 'A'));
  assert.equal(lines.some(line => line.dimensions?.project === 'B'), false, 'the other project must not take any of the credit');
  assert.equal(lines.filter(line => line.accountId === 'sales').reduce((sum, line) => sum + line.amountCents, 0), 9_999);
});

test('TB-4: a yen credit for one 9,250 project line keeps all 9,250 on that project and none on the 9,999 project', async () => {
  const yenInvoice = {
    id: 'i-yen', workspaceId: ws, currency: 'JPY',
    items: [
      { id: 'a', description: 'Project A fee', quantity: 1, amountCents: 9_999, accountId: 'sales', dimensions: { project: 'A' } },
      { id: 'b', description: 'Project B fee', quantity: 1, amountCents: 9_250, accountId: 'sales', dimensions: { project: 'B' } },
    ],
  } as unknown as Invoice;
  const lines = await postedLines(
    { invoiceId: 'i-yen', invoiceLineId: 'b', date: '2026-09-20', status: 'open', currency: 'JPY', amountCents: 9_250 } as Partial<CreditNote>,
    { invoice: yenInvoice, currency: 'JPY' },
  );
  const salesCents = lines.filter(line => line.accountId === 'sales').reduce((sum, line) => sum + line.amountCents, 0);
  assert.equal(salesCents, 9_250, 'the credit is ¥9,250 (9,250 minor units)');
  assert.equal(lines.some(line => line.dimensions?.project === 'A'), false, 'Project A keeps its whole ¥9,999; none of the credit lands there');
  assert.ok(lines.some(line => line.dimensions?.project === 'B' && line.amountCents === 9_250));
});

test('TB-4: a credit against a two-project invoice must choose a line or give its own lines', async () => {
  const db = new MemoryDb();
  db.seed('invoices/i1', invoice as unknown as Record<string, unknown>);
  const ctx = { db, workspaceId: ws, workspace: { id: ws, currency: 'USD' } } as never;
  await assert.rejects(
    checkCreditNoteSource(ctx, { invoiceId: 'i1', customerId: 'c1', date: '2026-09-20', amountCents: 9_999 }),
    /no lines and no chosen invoice line/,
  );
  await checkCreditNoteSource(ctx, { invoiceId: 'i1', invoiceLineId: 'b', customerId: 'c1', date: '2026-09-20', amountCents: 9_250 });
  await assert.rejects(
    checkCreditNoteSource(ctx, { invoiceId: 'i1', invoiceLineId: 'missing', customerId: 'c1', date: '2026-09-20', amountCents: 9_250 }),
    /not a line of the credited invoice/,
  );
});

test('TB-4: an invoice line without an id can still be chosen by its stable position', async () => {
  const noIds = {
    id: 'i-noid', workspaceId: ws, currency: 'USD',
    items: [
      { description: 'Project A fee', quantity: 1, amountCents: 10_000, accountId: 'sales', dimensions: { project: 'A' } },
      { description: 'Project B fee', quantity: 1, amountCents: 10_000, accountId: 'sales', dimensions: { project: 'B' } },
    ],
  } as unknown as Invoice;
  const chosen = creditInvoiceLineId(noIds.items![1], 1);
  assert.equal(creditNoteSourceProblem(noIds, { invoiceId: 'i-noid', invoiceLineId: chosen }), null);
  assert.match(creditNoteSourceProblem(noIds, { invoiceId: 'i-noid' }) || '', /no lines and no chosen invoice line/);
  const lines = await postedLines(
    { invoiceId: 'i-noid', invoiceLineId: chosen, date: '2026-09-20', status: 'open', currency: 'USD', amountCents: 10_000 } as Partial<CreditNote>,
    { invoice: noIds },
  );
  assert.ok(lines.some(line => line.dimensions?.project === 'B'));
  assert.equal(lines.some(line => line.dimensions?.project === 'A'), false);
});

test('TB-4: explicit credit lines must explain the total, carry usable accounts and preserve their amounts', async () => {
  await assert.rejects(
    postedLines({
      invoiceId: 'i1', date: '2026-09-20', status: 'open', currency: 'USD', amountCents: 10_000,
      lines: [
        { description: 'A', amountCents: 6_000, accountId: 'sales', dimensions: { project: 'A' } },
        { description: 'B', amountCents: 3_000, accountId: 'sales', dimensions: { project: 'B' } },
      ],
    } as Partial<CreditNote>),
    /add up to/,
  );
  await assert.rejects(
    postedLines({
      invoiceId: 'i1', date: '2026-09-20', status: 'open', currency: 'USD', amountCents: 10_000,
      lines: [{ description: 'B only', amountCents: 0, accountId: 'sales', dimensions: { project: 'B' } }],
    } as Partial<CreditNote>),
    /positive amount/,
  );
  await assert.rejects(
    postedLines({
      invoiceId: 'i1', date: '2026-09-20', status: 'open', currency: 'USD', amountCents: 10_000,
      lines: [{ description: 'Wrong account', amountCents: 10_000, accountId: 'ar', dimensions: { project: 'B' } }],
    } as Partial<CreditNote>),
    /income account/,
  );
  const lines = await postedLines({
    invoiceId: 'i1', date: '2026-09-20', status: 'open', currency: 'USD', amountCents: 10_000,
    lines: [
      { description: 'A', amountCents: 6_000, accountId: 'sales', dimensions: { project: 'A' } },
      { description: 'B', amountCents: 4_000, accountId: 'sales', dimensions: { project: 'B' } },
    ],
  } as Partial<CreditNote>);
  assert.equal(lines.find(line => line.dimensions?.project === 'A' && line.accountId === 'sales')?.amountCents, 6_000);
  assert.equal(lines.find(line => line.dimensions?.project === 'B' && line.accountId === 'sales')?.amountCents, 4_000);
});

test('TB-4: scoped tax reports follow the chosen invoice line or explicit credit lines', () => {
  const taxInvoice = {
    id: 'i-tax', status: 'sent', date: '2026-09-01', currency: 'USD', amountCents: 22_000,
    taxVersion: 2, taxAmountCents: 2_000,
    items: [
      { id: 'ta', description: 'A', amountCents: 10_000, accountId: 'sales', dimensions: { project: 'A' } },
      { id: 'tb', description: 'B', amountCents: 10_000, accountId: 'sales', dimensions: { project: 'B' } },
    ],
  };
  const credit = { id: 'cn-tax', invoiceId: 'i-tax', invoiceLineId: 'tb', status: 'open', date: '2026-09-20', currency: 'USD', amountCents: 11_000, taxVersion: 2, taxAmountCents: 1_000 };
  const filterB = { dimensionId: 'project', value: 'B' };
  const scopedB = scopeTaxReturnDocuments({ invoices: [taxInvoice as never], bills: [], creditNotes: [credit as never], vendorCredits: [] }, filterB);
  assert.equal(scopedB.creditNotes.length, 1);
  assert.equal((scopedB.creditNotes[0] as { amountCents?: number }).amountCents, 11_000);
  const scopedA = scopeTaxReturnDocuments({ invoices: [taxInvoice as never], bills: [], creditNotes: [credit as never], vendorCredits: [] }, { dimensionId: 'project', value: 'A' });
  assert.equal(scopedA.creditNotes.length, 0, 'a credit for Project B is not reported under Project A');
});

/**
 * Reports that must say the same (#1659 "Reports agree"), on the books of the play in other currencies: after every step
 * every report of a random period is held to the trial balance (which the play checks against its own calculation), and what
 * customers owe and suppliers are owed, today and on an earlier day, is what the invoices, bills and credits stand at in the
 * books. Every play has a number: LF_PLAY_SEED=7 plays that one again, LF_PLAY_STEPS sets how long, LF_PLAY_STORY=1 tells it.
 */
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { startCompanies, type Companies, type Row } from './helpers/companyJourney';
import { playCurrencies, type PlayedBooks } from './helpers/currenciesPlay';
import { owedFilesAgree, type OwedAsked } from './helpers/filesAgree';
import { reportsAgree } from './helpers/reportsAgree';
import type { Payment } from '../types';

const SEEDS = process.env.LF_PLAY_SEED ? process.env.LF_PLAY_SEED.split(',').map(Number) : [1, 2, 3, 4];
const STEPS = Number(process.env.LF_PLAY_STEPS) || 25;
const sum = (rows: Row[], key: string) => rows.reduce((total, row) => total + row[key], 0);

/** What customers owe and suppliers are owed on a day, in every report that says it. */
async function owedAgrees({ report, owedOn, story, today }: PlayedBooks, day: string) {
  const owed = owedOn(day), when = `on ${day}\n${story()}`;
  const balances = await report('party-balances', { asOfDate: day });
  assert.equal(sum(balances.customerRows, 'balanceCents'), owed.invoices - owed.credits, `the balances of customers ${when}`);
  assert.equal(sum(balances.vendorRows, 'balanceCents'), owed.bills, `the balances of suppliers ${when}`);
  assert.equal(sum(balances.contactRows, 'netCents'), owed.invoices - owed.credits - owed.bills, `the balances of everybody ${when}`);
  for (const [side, cents, credits] of [['customer', owed.invoices, owed.credits], ['vendor', owed.bills, 0]] as const) {
    const aging = await report('party-aging', { side, asOfDate: day, detail: 'documents' });
    assert.equal(sum(aging.rows, 'total'), cents, `the aging of ${side}s ${when}`);
    assert.equal(sum(aging.documents, 'openBaseCents'), cents, `the documents behind the aging of ${side}s ${when}`);
    const summary = await report(`registry/${side === 'customer' ? 'ar' : 'ap'}-aging-summary`, { asOfDate: day });
    assert.equal(summary.metadata.totalCents, cents - credits, `the aging of ${side}s as a file is the control account ${when}`);
    assert.equal(summary.metadata.openCreditsCents, credits, `the open credits shown under the aging of ${side}s ${when}`);
    if (day === today) assert.equal((await report('aging', { type: side === 'customer' ? 'ar' : 'ap' })).total, cents, `the aging of ${side}s as one figure ${when}`);
  }
}

/** The same in the overview and in every file that says it. */
async function owedFiles({ c, books, report, owedOn, story, today, first, docs }: PlayedBooks, day: string) {
  const [screen, balances, settlements, payments] = await Promise.all([report('../balances/dashboard-snapshot', {}), report('party-balances', { asOfDate: today }), c.rows('paymentAllocations'), c.rows('payments')]);
  owedFilesAgree({
    books, day, today, from: first, screen: screen.values as OwedAsked['screen'], settlements: settlements as unknown as OwedAsked['settlements'], payments: payments as Payment[],
    owed: owedOn(day), now: owedOn(today), documents: docs, vendorBalances: Object.fromEntries(balances.vendorRows.map((row: Row) => [row.vendorId, row.balanceCents])),
    say: what => `${what}\n${story()}`,
  });
}

describe('reports that must agree, played', { skip: !process.env.LF_TEST_DATABASE_URL && 'needs LF_TEST_DATABASE_URL' }, () => {
  let app: Companies;
  before(async () => { app = await startCompanies('reports-play'); });
  after(() => app?.stop());

  for (const seed of SEEDS) test(`play ${seed}`, { timeout: 300_000 }, () => playCurrencies(app, seed, STEPS, async books => {
    const from = books.someDay(), to = books.someDay(from);
    await reportsAgree({ ...books, from, to, dimension: 'location' });
    await owedAgrees(books, books.today);
    const day = books.someDay();
    await owedAgrees(books, day);
    await owedFiles(books, day);
    await owedFiles(books, books.today);
  }));
});

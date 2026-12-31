/**
 * HARD-10: invoices (bills), credits, payments, advances, refunds, write-offs and their undoing, played in a random order
 * against the real program, in the books' currency (euro, yen, dinar) and in foreign ones, for two branches with a balance sheet each. Odd
 * plays are customers', even ones suppliers'. Nothing here knows how a settlement is worked out. It knows what must hold
 * whatever the order was:
 *   after every step    every entry balances, as a whole and for each branch; no step ends in a server error
 *   when all is settled nobody owes anything: the receivable (payable), and what is kept back, are zero, as a whole and
 *                       for each branch (when the owner chose an account between branches); the money held in advance is what the payments say is still unused
 * A failure prints the seed and the steps, so the same play can be repeated: LF_PLAY_SEED=7 runs only that one (7,8,9 those three);
 * LF_PLAY_STORY=1 prints the steps of a play that passes too.
 */
import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { DATA_CHECKS, runDataChecks } from '../lib/dataChecks';
import { lineAmount } from '../lib/txFilters';
import { minorUnitRate } from '../lib/currencyMinorUnits';
import { startCompanies, type Companies, type Company, type Row } from './helpers/companyJourney';

const BRANCHES = ['North', 'South'];
const SEEDS = process.env.LF_PLAY_SEED ? process.env.LF_PLAY_SEED.split(',').map(Number) : [1, 2, 3, 4, 5, 6];
const STEPS = Number(process.env.LF_PLAY_STEPS) || 35;
type Money = { currency: string; exchangeRate?: number };
/** The books' currency, and what documents are in: with two decimals, none (yen) and three (dinar). */
const BOOKS: Array<{ books: string; money: Money[] }> = [
  { books: 'EUR', money: [{ currency: 'EUR' }, { currency: 'USD', exchangeRate: 1.3 }, { currency: 'USD', exchangeRate: 0.9137 }, { currency: 'JPY', exchangeRate: 0.0061 }] },
  { books: 'JPY', money: [{ currency: 'JPY' }, { currency: 'USD', exchangeRate: 151.37 }, { currency: 'KWD', exchangeRate: 493.1 }] },
  { books: 'KWD', money: [{ currency: 'KWD' }, { currency: 'USD', exchangeRate: 0.3071 }, { currency: 'JPY', exchangeRate: 0.00203 }] },
];

/** The same numbers for the same seed (mulberry32). */
function dice(seed: number) {
  let state = seed;
  const next = () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const upTo = (most: number) => 1 + Math.floor(next() * most);
  return { next, upTo, pick: <T,>(list: readonly T[]): T => list[Math.floor(next() * list.length)] };
}

describe('settlements in a random order leave nothing open', { skip: !process.env.LF_TEST_DATABASE_URL && 'LF_TEST_DATABASE_URL not set' }, () => {
  let app: Companies;
  // a new owner for each play: a plan holds two companies
  beforeEach(async () => { app = await startCompanies('settlement-play'); });
  afterEach(async () => { await app?.stop(); });

  for (const seed of SEEDS) test(`play ${seed}`, { timeout: 240_000 }, async () => {
    const { next, upTo, pick } = dice(seed);
    // two plays (one of each side) in each currency, then again
    const { books, money: currencies } = BOOKS[Math.floor((seed - 1) / 2) % BOOKS.length];
    const c: Company = await app.company({ name: `Moss & Tern ${seed}`, kinds: ['multi_brand_ecommerce'], currency: books, timezone: 'Europe/Dublin', labels: { location: { values: BRANCHES, ownBalance: true } } });
    const selling = seed % 2 === 1;
    const side = selling
      ? { party: 'Acme', parties: 'customers', partyId: 'customerId', partyName: 'customerName', documents: 'invoices', type: 'invoice', documentId: 'invoiceId', credits: 'creditNotes', note: 'CN', kind: 'customer', sign: 1 }
      : { party: 'Claywork', parties: 'vendors', partyId: 'vendorId', partyName: 'vendorName', documents: 'bills', type: 'bill', documentId: 'billId', credits: 'vendorCredits', note: 'VC', kind: 'vendor', sign: -1 };
    await c.importRows(side.parties, [{ name: side.party }]);
    const control = c.account(c.codeOf(selling ? 'Receivables' : 'Payables'));
    await c.addAccount('1190', 'Retainage Receivable', 'asset', 'Receivables');
    await c.addAccount('1390', 'Between branches', 'asset', 'Other');
    await c.addAccount('1395', 'Paid in advance to suppliers', 'asset', 'Other');
    await c.addAccount('2390', 'Customer Deposits', 'liability', 'Other');
    await c.addAccount('5990', 'Bad debt', 'expense', 'Expense');
    // without this account a credit of one branch used for another posts nothing between them: only the whole ends at zero
    const between = seed % 5 !== 0;
    await c.run('workspace.settings', { defaultAccountMappings: { ...(between ? { 'between labels': c.account('1390') } : {}), 'customer deposits': c.account('2390'), 'vendor prepayments': c.account('1395') } });
    const partyId = await c.idOf(side.parties, side.party), cash = c.account('1010');
    const keptBack = c.account('1190'), advances = c.account(selling ? '2390' : '1395');
    const steps: string[] = [];
    const story = () => `seed ${seed}:\n  ${steps.join('\n  ')}`;
    let day = 1, number = 0;
    const today = () => `2026-${String(3 + Math.floor((day - 1) / 28)).padStart(2, '0')}-${String(1 + (day - 1) % 28).padStart(2, '0')}`;

    /** One step: it may be refused with a reason, never fail. */
    const step = async (what: string, name: string, input: Row): Promise<Row | null> => {
      const answer = await c.refused(name, input);
      steps.push(`${what}: ${answer.status < 300 ? 'done' : `${answer.status} ${String(answer.body?.message ?? answer.body?.error ?? '')}`}`);
      assert.ok(answer.status < 500, `a step failed\n${story()}`);
      return answer.status < 300 ? (answer.body.data ?? answer.body) as Row : null;
    };
    const checked = new Set<string>();
    const entriesBalance = async () => {
      for (const entry of await c.rows('transactions')) {
        if (checked.has(entry.id)) continue;
        checked.add(entry.id);
        const inBooks = (entry.lines as Row[]).map(l => ({ branch: l.dimensions?.location, cents: lineAmount(l as never, entry as never, books) }));
        for (const branch of [undefined, ...BRANCHES]) {
          const left = inBooks.filter(l => branch === undefined || l.branch === branch).reduce((sum, l) => sum + l.cents, 0);
          assert.equal(left, 0, `"${entry.description}" (${entry.metadata?.type}) is ${left} off${branch ? ` for ${branch}` : ''}: ${JSON.stringify(entry.lines.map((l: Row) => [l.accountName, l.amountCents, l.baseAmountCents, l.dimensions?.location]))}\n${story()}`);
        }
      }
    };
    const due = (d: Row) => d.amountCents - Math.min(d.amountCents, d.depositCents || 0) - (d.amountPaidCents || 0) - (d.writtenOffCents || 0);
    const documents = async () => (await c.rows(side.documents)).filter(d => due(d) > 0);
    const credits = async () => (await c.rows(side.credits)).filter(n => n.remainingCents > 0);
    const money = (m: Row) => `${m.currency}${m.exchangeRate ? `@${m.exchangeRate}` : ''}`;
    const rateOnTheDay = (doc: Row) => (doc.currency !== books && next() < 0.5 ? { paymentExchangeRate: Number((doc.exchangeRate * (0.9 + next() * 0.2)).toPrecision(5)), paymentRateSource: 'typed' } : {});
    const part = (most: number) => (next() < 0.45 ? most : upTo(most));

    const moves: Record<string, () => Promise<unknown>> = {
      bill: async () => {
        const m = pick(currencies), lines = BRANCHES.filter(() => next() < 0.7).map(branch => [selling ? '4000' : '5990', upTo(20_000), { location: branch }] as [string, number, Record<string, string>]);
        if (!lines.length) return;
        // a discount on a line of its own, which may be all that its branch has on the document
        const whole = lines.reduce((sum, l) => sum + l[1], 0);
        if (next() < 0.25 && whole > 20) lines.push([selling ? '4000' : '5990', -upTo(Math.floor(whole / 5)), { location: pick(BRANCHES) }]);
        const total = lines.reduce((sum, l) => sum + l[1], 0);
        const more = { ...(selling && next() < 0.25 ? { retainageCents: Math.floor(total / 10) } : {}), ...(selling && next() < 0.2 ? { depositCents: upTo(Math.ceil(total / 3)) } : {}) };
        const id = await c[side.type as 'invoice' | 'bill'](`D-${++number}`, side.party, today(), '2026-12-31', lines, { ...m, ...more });
        steps.push(`${side.type} ${id.slice(-5)} ${money(m)} ${lines.map(l => `${l[2].location} ${l[1]}`).join(', ')} ${JSON.stringify(more)}`);
      },
      credit: async () => {
        const of = pick(await c.rows(side.documents));
        if (!of) return;
        const amountCents = upTo(of.amountCents), id = `${c.id}_${side.note}-${++number}`;
        await step(`credit ${side.note}-${number} of ${of.number} ${amountCents}`, 'document.post', { action: 'create', collection: side.credits, docId: id, data: { number: `${side.note}-${number}`, [side.partyId]: partyId, [side.partyName]: side.party, [side.documentId]: of.id, date: today(), status: 'open', currency: of.currency, ...(of.exchangeRate ? { exchangeRate: of.exchangeRate } : {}), amountCents, remainingCents: amountCents } });
      },
      pay: async () => {
        const open = await documents(), first = pick(open);
        if (!first) return;
        const group = open.filter(i => i.currency === first.currency && (i.exchangeRate || 1) === (first.exchangeRate || 1) && (i === first || next() < 0.3));
        const allocations = group.map(i => ({ documentId: i.id, documentType: side.type, amountCents: part(due(i)) }));
        // sometimes more than what is owed: the rest is an advance
        const more = next() < 0.25 ? upTo(9_000) : 0;
        const amountCents = allocations.reduce((sum, a) => sum + a.amountCents, 0) + more, day = rateOnTheDay(first);
        await step(`pay ${group.map((i, n) => `${i.number} ${allocations[n].amountCents}`).join(' + ')}${more ? ` and ${more} in advance` : ''} ${JSON.stringify(day)}`, 'payment.receive', { [side.partyId]: partyId, amountCents, paymentDate: today(), paymentMethod: 'bank_transfer', cashAccountId: cash, allocations, ...day });
      },
      useAdvance: async () => {
        const payment = pick((await c.rows('payments')).filter(p => p.status !== 'void' && p.unappliedCents > 0));
        const to = payment && pick((await documents()).filter(d => d.currency === payment.currency && (d.exchangeRate || 1) === (payment.exchangeRate || 1)));
        if (!to) return;
        const amountCents = part(Math.min(payment.unappliedCents, due(to)));
        await step(`use the advance of ${payment.number} on ${to.number} ${amountCents}`, 'payment.apply', { paymentId: payment.id, date: today(), allocations: [{ documentId: to.id, documentType: side.type, amountCents }] });
      },
      use: async () => {
        const credit = pick(await credits());
        const to = credit && pick((await documents()).filter(i => i.currency === credit.currency));
        if (!to) return;
        const amountCents = part(Math.min(credit.remainingCents, due(to)));
        await step(`use ${credit.number} on ${to.number} ${amountCents}`, 'payment.creditapply', { kind: side.kind, creditId: credit.id, documentId: to.id, amountCents, date: today() });
      },
      useAll: () => step('use all credits', 'payment.creditsautoapply', { kind: side.kind }),
      refund: async () => {
        const credit = pick(await credits());
        if (!credit) return;
        const amountCents = part(credit.remainingCents);
        await step(`refund ${credit.number} ${amountCents}`, 'payment.creditrefund', { kind: side.kind, creditId: credit.id, amountCents, cashAccountId: cash, date: today() });
      },
      undoRefund: async () => {
        const entry = pick((await c.rows('transactions')).filter(t => t.metadata?.type === 'credit-refund' && !t.reversalEventId));
        if (!entry) return;
        const credit = async () => (await c.rows(side.credits)).find(n => n.id === entry.metadata.refundOfCreditId)!;
        const before = await credit();
        await step(`undo refund of ${String(entry.metadata.refundOfCreditId).slice(-5)}`, 'journal.reverse', { id: entry.id, reversalDate: today() });
        const after = await credit();
        const paid = Math.abs(entry.metadata.documentAmountCents || (entry.lines as Row[]).filter(l => l.accountId === cash).reduce((sum, l) => sum + l.amountCents, 0));
        assert.deepEqual([after.remainingCents - before.remainingCents, before.refundedCents - after.refundedCents], [paid, paid], `the credit holds again what was paid out\n${story()}`);
      },
      voidPayment: async () => {
        const payment = pick((await c.rows('payments')).filter(p => p.status !== 'void'));
        if (payment) await step(`void payment ${payment.number} ${payment.amountCents}`, 'payment.void', { paymentId: payment.id, date: today() });
      },
      writeOff: async () => {
        const invoice = pick(await documents());
        if (invoice && selling) await step(`write off ${invoice.number}`, 'invoice.writeoff', { invoiceId: invoice.id, badDebtAccountId: c.account('5990'), date: today() });
      },
      undoWriteOff: async () => {
        const invoice = pick((await c.rows('invoices')).filter(i => i.writtenOffCents));
        if (invoice) await step(`undo write-off of ${invoice.number}`, 'invoice.writeoffreverse', { invoiceId: invoice.id, date: today() });
      },
    };
    const often = ['bill', 'bill', 'credit', 'credit', 'pay', 'pay', 'pay', 'use', 'use', 'useAdvance', 'refund', 'refund', 'undoRefund', 'voidPayment', 'writeOff', 'undoWriteOff', 'useAll'];
    for (let i = 0; i < STEPS; i += 1) {
      await moves[pick(often)]();
      day += upTo(3);
      if (i % 5 === 4) await entriesBalance();
    }

    // settle what is left: every document is paid, every credit is paid back
    for (const document of await documents()) await step(`the rest of ${document.number}`, 'payment.receive', { [side.partyId]: partyId, amountCents: due(document), paymentDate: today(), paymentMethod: 'bank_transfer', cashAccountId: cash, allocations: [{ documentId: document.id, documentType: side.type, amountCents: due(document) }] });
    for (const credit of await credits()) await step(`the rest of ${credit.number}`, 'payment.creditrefund', { kind: side.kind, creditId: credit.id, amountCents: credit.remainingCents, cashAccountId: cash, date: today() });
    if (process.env.LF_PLAY_STORY) console.log(story());
    // a remainder worth less than the smallest coin of the books (a fils in yen books) has nothing to post: it was refused above
    const worthSomething = (d: Row, cents: number) => Math.round(cents * minorUnitRate(d.exchangeRate || 1, d.currency, books)) > 0;
    assert.deepEqual([(await documents()).filter(d => worthSomething(d, due(d))).length, (await credits()).filter(n => worthSomething(n, n.remainingCents)).length], [0, 0], `everything could be settled\n${story()}`);
    await entriesBalance();
    const alarms = runDataChecks({ transactions: await c.rows('transactions'), payments: await c.rows('payments'), baseCurrency: books } as never, DATA_CHECKS.filter(check => check.id === 'payment-ledger'));
    assert.deepEqual(alarms.map(a => a.title), [], `Data Health finds each payment's entry right\n${story()}`);
    const entries = (await c.rows('transactions')).filter(t => t.status !== 'void');
    const held = (accountId: string, branch?: string, of = entries) => of.flatMap(t => (t.lines as Row[]).filter(l => l.accountId === accountId && (branch === undefined || l.dimensions?.location === branch)).map(l => lineAmount(l as never, t as never, books))).reduce((sum, cents) => sum + cents, 0);
    assert.deepEqual([control, keptBack].flatMap(account => [undefined, ...(between ? BRANCHES : [])].map(branch => held(account, branch))).filter(cents => cents !== 0), [], `what is owed and what is kept back, as a whole and for each branch\n${story()}`);
    // the month-end checklist, for every month of the play as it was then: what is open beside what the accounts hold
    for (const month of new Set((await c.rows('transactions')).map(t => String(t.date).slice(0, 7)))) {
      const { metadata } = await c.report('registry/month-end-checklist', { asOfDate: `${month}-15` });
      for (const one of metadata.agreements) assert.equal(one.recordsCents, one.booksCents, `${one.id} at the end of ${month}\n${story()}`);
    }
    const unused = (await c.rows('payments')).filter(p => p.status !== 'void').reduce((sum, p) => sum + (p.unappliedBaseCents || 0), 0);
    const deposits = held(advances, undefined, entries.filter(t => t.metadata?.type === 'invoice-deposit'));
    assert.equal(held(advances) - deposits + side.sign * unused, 0, `the money held in advance\n${story()}`);
  });
});

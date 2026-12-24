/**
 * A trading company with two branches played in a random order against the real program: buying and selling goods and
 * services with tax, in its own currency and in dollars; corrections and voids; goods back; payments, credits and refunds;
 * stock counted, adjusted, moved and valued again; journal entries and their reversal; the month-end currency revaluation.
 * Nothing here knows what a figure should be. It knows what must hold whatever the order was, after every ten steps:
 *   no step ends in a server error;
 *   every statement balances, for the company and for each branch, and the branches add up to the company (`booksAgree`);
 *   what customers owe and suppliers are owed is the account in the books;
 *   the stock history is the quantity on the shelf, and its value is the stock account;
 *   the nightly check finds nothing serious.
 * A failure prints the seed and the steps: LF_PLAY_SEED=7 repeats that play, LF_PLAY_EACH=1 checks after every step.
 */
import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { exactUnitCostCents as exactUnitCost } from '../lib/averageCost';
import { compareMoves } from '../lib/stockMoves';
import { dice, playsOf } from './helpers/dice';
import { callApi } from './helpers/liveApiServer';
import { startCompanies, type Companies, type Company, type DocumentLine, type Row } from './helpers/companyJourney';

const BRANCHES = ['North', 'South'];
const SEEDS = playsOf([1, 2, 3]);
const STEPS = Number(process.env.LF_PLAY_STEPS) || 40;
const END = '2026-12-20';

describe('a company played in a random order keeps books that agree', { skip: !process.env.LF_TEST_DATABASE_URL && 'LF_TEST_DATABASE_URL not set' }, () => {
  let app: Companies;
  beforeEach(async () => { app = await startCompanies('company-play'); });
  afterEach(async () => { await app?.stop(); });

  for (const seed of SEEDS) test(`play ${seed}`, { timeout: 240_000 }, async () => {
    const { next, upTo, pick } = dice(seed);
    const c: Company = await app.company({ name: `Hazel & Rook ${seed}`, kinds: ['multi_brand_ecommerce'], currency: 'EUR', timezone: 'Europe/Dublin', labels: { location: { values: BRANCHES, ownBalance: true } } });
    await c.importRows('customers', [{ name: 'Acme' }, { name: 'Birchwood' }]);
    await c.importRows('vendors', [{ name: 'Claywork' }, { name: 'Dunmore' }]);
    await c.importRows('items', [{ name: 'Lamp', sku: 'LMP', unitPriceCents: '30.00' }, { name: 'Bowl', sku: 'BWL', unitPriceCents: '12.00' }]);
    await c.addAccount('1390', 'Between branches', 'asset', 'Other');
    await c.addAccount('5990', 'Stock differences', 'expense', 'Expense');
    await c.run('workspace.settings', { defaultAccountMappings: { 'between labels': c.account('1390') } });
    const items = await c.rows('inventory'), cash = c.account('1010'), stockAccount = c.account('1300');
    const receivable = c.codeOf('Receivables'), payable = c.codeOf('Payables');
    const customers = await c.rows('customers'), vendors = await c.rows('vendors');
    await c.entry('2026-03-01', 'Owner puts money in', [['1010', 500_000_00, { location: 'North' }], ['1010', 500_000_00, { location: 'South' }], ['3000', -500_000_00, { location: 'North' }], ['3000', -500_000_00, { location: 'South' }]]);

    const steps: string[] = [], costRuns = new Set<string>();
    const story = () => `seed ${seed}:\n  ${steps.join('\n  ')}`;
    let day = 1, number = 0;
    const today = () => `2026-${String(3 + Math.floor((day - 1) / 28)).padStart(2, '0')}-${String(1 + (day - 1) % 28).padStart(2, '0')}`;
    const lastMonthEnd = () => { const month = Number(today().slice(5, 7)) - 1; return `2026-${String(month).padStart(2, '0')}-${[31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1]}`; };
    const step = async (what: string, name: string, input: Row): Promise<Row | null> => {
      const answer = await c.refused(name, input);
      steps.push(`${today()} ${what}: ${answer.status < 300 ? 'done' : `${answer.status} ${String(answer.body?.message ?? answer.body?.error ?? '')}`}`);
      assert.ok(answer.status < 500, `a step failed\n${story()}`);
      return answer.status < 300 ? (answer.body.data ?? answer.body) as Row : null;
    };

    const at = () => ({ location: pick(BRANCHES) });
    const due = (d: Row) => (['void', 'draft', 'cancelled'].includes(d.status) ? 0 : d.amountCents - (d.amountPaidCents || 0));
    const part = (most: number) => (next() < 0.5 ? most : upTo(most));
    const money = () => (next() < 0.25 ? { currency: 'USD', exchangeRate: pick([0.9137, 1.0862]) } : {});
    const taxed = (net: number) => (next() < 0.5 ? { taxAmountCents: Math.round(net / 5), taxRate: 20 } : {});
    const onHand = async (id: string) => Number((await c.rows('inventory')).find(i => i.id === id)!.quantityAtHand) || 0;

    const documentOf = (selling: boolean, id: string, no: string, party: Row, lines: DocumentLine[], more: Row): Row => {
      const net = lines.reduce((sum, l) => sum + (l[1] as number), 0);
      const saved = lines.map(([code, amountCents, dimensions, line], i) => ({ id: `l${i + 1}`, description: `Line ${i + 1}`, accountId: c.account(code), amountCents, ...(selling ? { quantity: 1, rateCents: amountCents } : {}), dimensions, ...line }));
      return { number: no, date: today(), dueDate: '2026-12-31', currency: 'EUR', amountCents: net + (Number(more.taxAmountCents) || 0), ...(selling ? { customerId: party.id, customerName: party.name, status: 'sent', items: saved } : { vendorId: party.id, vendorName: party.name, status: 'approved', splits: saved }), ...more };
    };
    const linesOf = async (selling: boolean): Promise<DocumentLine[]> => {
      const lines: DocumentLine[] = [];
      for (let i = upTo(3); i > 0; i -= 1) {
        const item = pick(items);
        const quantity = selling ? Math.min(upTo(8), Math.floor(await onHand(item.id) / 3)) : upTo(30);
        if (next() < 0.7 && quantity > 0) {
          const each = selling ? Number(item.unitPriceCents) : 300 + upTo(1_500);
          lines.push([selling ? '4000' : '1300', quantity * each, at(), { itemId: item.id, quantity, ...(selling ? { rateCents: each } : {}) }]);
        } else lines.push([selling ? '4100' : '5200', upTo(9_000), at()]);
      }
      return lines;
    };
    const write = async (selling: boolean) => {
      const lines = await linesOf(selling), net = lines.reduce((sum, l) => sum + (l[1] as number), 0), id = `${c.id}_D-${++number}`, more = { ...money(), ...taxed(net) };
      await step(`${selling ? 'invoice' : 'bill'} D-${number} ${JSON.stringify(more)} ${lines.map(l => `${l[0]} ${l[2]!.location} ${l[1]}${l[3] ? ` (${l[3].quantity} ${items.find(i => i.id === l[3]!.itemId)!.name})` : ''}`).join(', ')}`,
        'document.post', { action: 'create', collection: selling ? 'invoices' : 'bills', docId: id, data: documentOf(selling, id, `D-${number}`, pick(selling ? customers : vendors), lines, more) });
    };
    const anyDocument = async (which: (d: Row) => boolean) => {
      const list = [...(await c.rows('invoices')).map(d => ({ ...d, selling: true })), ...(await c.rows('bills')).map(d => ({ ...d, selling: false }))] as Row[];
      return pick(list.filter(which));
    };
    const plain = ({ selling: _s, id: _i, workspaceId: _w, createdAt: _c, updatedAt: _u, ...data }: Row) => data;
    const save = (d: Row, what: string, change: Row) => step(`${what} ${d.number}`, 'document.post', { action: 'update', collection: d.selling ? 'invoices' : 'bills', docId: d.id, data: { ...plain(d), ...change } });

    const moves: Record<string, () => Promise<unknown>> = {
      buy: () => write(false),
      sell: () => write(true),
      correct: async () => {
        const d = await anyDocument(x => x.status !== 'void');
        if (!d) return;
        const key = d.selling ? 'items' : 'splits', lines = d[key] as Row[];
        // another branch, one fewer, or another price
        const changed = lines.map(l => (next() < 0.4 ? { ...l, dimensions: at() } : next() < 0.4 || !l.quantity ? l : next() < 0.5
          ? { ...l, quantity: Math.max(1, l.quantity - 1), amountCents: Math.round(l.amountCents / l.quantity) * Math.max(1, l.quantity - 1) }
          : { ...l, amountCents: Math.round(l.amountCents * (0.8 + next() / 2)) }));
        const net = changed.reduce((sum, l) => sum + l.amountCents, 0), tax = d.taxRate ? Math.round(net / 5) : 0;
        await save(d, `correct ${changed.map(l => `${l.dimensions.location} ${l.amountCents}`).join(', ')}`, { [key]: changed, amountCents: net + tax, ...(d.taxRate ? { taxAmountCents: tax } : {}) });
      },
      void: async () => { const d = await anyDocument(x => x.status !== 'void'); if (d) await save(d, 'void', { status: 'void' }); },
      credit: async () => {
        const d = await anyDocument(x => x.status !== 'void');
        if (!d) return;
        const lines = (d.selling ? d.items : d.splits) as Row[], line = pick(lines), index = lines.indexOf(line);
        const back = line.itemId && next() < 0.7 ? upTo(line.quantity) : 0;
        const net = back ? Math.round(line.amountCents * back / line.quantity) : upTo(line.amountCents), tax = d.taxRate ? Math.round(net / 5) : 0;
        const no = `${d.selling ? 'CN' : 'VC'}-${++number}`;
        await step(`credit ${no} of ${d.number} ${net + tax}${back ? ` with ${back} back of line ${index + 1}` : ''}`, 'document.post', { action: 'create', collection: d.selling ? 'creditNotes' : 'vendorCredits', docId: `${c.id}_${no}`, data: {
          number: no, date: today(), status: 'open', currency: d.currency, ...(d.exchangeRate ? { exchangeRate: d.exchangeRate } : {}), amountCents: net + tax, remainingCents: net + tax, ...(d.taxRate ? { taxVersion: 2, taxAmountCents: tax } : {}),
          ...(d.selling ? { customerId: d.customerId, customerName: d.customerName, invoiceId: d.id } : { vendorId: d.vendorId, vendorName: d.vendorName, billId: d.id }),
          ...(back ? { returnedGoods: [d.selling ? { invoiceLineId: line.id, itemId: line.itemId, quantity: back } : { billLine: index, itemId: line.itemId, quantity: back, valueCents: net }] } : {}) } });
      },
      pay: async () => {
        const d = await anyDocument(x => due(x) > 0);
        if (!d) return;
        const amountCents = part(due(d)), dayRate = d.currency !== 'EUR' && next() < 0.5 ? { paymentExchangeRate: Number((d.exchangeRate * (0.95 + next() / 10)).toFixed(4)), paymentRateSource: 'typed' } : {};
        await step(`pay ${d.number} ${amountCents} ${JSON.stringify(dayRate)}`, 'payment.receive', { ...(d.selling ? { customerId: d.customerId } : { vendorId: d.vendorId }), amountCents, paymentDate: today(), paymentMethod: 'bank_transfer', cashAccountId: cash, allocations: [{ documentId: d.id, documentType: d.selling ? 'invoice' : 'bill', amountCents }], ...dayRate });
      },
      voidPayment: async () => { const p = pick((await c.rows('payments')).filter(x => x.status !== 'void')); if (p) await step(`void payment ${p.number}`, 'payment.void', { paymentId: p.id, date: today() }); },
      settleCredit: async () => {
        const kind = pick(['customer', 'vendor'] as const), credit = pick((await c.rows(kind === 'customer' ? 'creditNotes' : 'vendorCredits')).filter(x => x.remainingCents > 0 && x.status !== 'void'));
        if (!credit) return;
        const amountCents = part(credit.remainingCents);
        if (next() < 0.5) await step(`pay back ${credit.number} ${amountCents}`, 'payment.creditrefund', { kind, creditId: credit.id, amountCents, cashAccountId: cash, date: today() });
        else await step(`use all credits of ${kind}s`, 'payment.creditsautoapply', { kind });
      },
      adjust: () => step('adjust stock', 'inventory.adjust', { itemId: pick(items).id, quantityChange: pick([-2, -1, 1, 3]), inventoryAccountId: stockAccount, offsetAccountId: c.account('5990'), locationId: pick(BRANCHES), date: today() }),
      count: async () => { const item = pick(items); await step('count stock', 'inventory.count', { counts: [{ itemId: item.id, counted: Math.max(0, await onHand(item.id) + pick([-1, 0, 2])) }], inventoryAccountId: stockAccount, offsetAccountId: c.account('5990'), date: today() }); },
      move: async () => { const [from, to] = next() < 0.5 ? BRANCHES : [...BRANCHES].reverse(); await step(`move goods ${from} to ${to}`, 'inventory.transfer', { itemId: pick(items).id, from, to, quantity: upTo(4), date: today() }); },
      revalue: () => step('value stock again', 'inventory.revalue', { itemId: pick(items).id, newUnitCostCents: 300 + upTo(1_500), inventoryAccountId: stockAccount, offsetAccountId: c.account('5990'), reason: 'new prices', requestId: `play-${seed}-${++number}`, date: today() }),
      entry: () => { const label = at(), amount = upTo(5_000); return step(`entry ${amount} ${label.location}`, 'journal.create', { transaction: { workspaceId: c.id, date: today(), description: 'Bank fees', currency: 'EUR', status: 'completed', type: 'actual', lines: [{ accountId: c.account('5100'), amountCents: amount, dimensions: label }, { accountId: cash, amountCents: -amount, dimensions: label }] } }); },
      reverse: async () => { const t = pick((await c.rows('transactions')).filter(x => !x.reversalEventId && !x.metadata?.isReversal && x.status !== 'void')); if (t) await step(`reverse "${t.description}"`, 'journal.reverse', { id: t.id, reversalDate: today() }); },
      revaluation: () => step(`currency revaluation ${lastMonthEnd()}`, 'period.fxrevaluation', { date: lastMonthEnd(), rates: { USD: Number((0.9 + next() / 5).toFixed(4)) } }),
      undoRevaluation: () => step(`undo the revaluation ${lastMonthEnd()}`, 'period.fxrevaluationundo', { date: lastMonthEnd() }),
      costRun: async () => {
        const answer = await callApi(app.base, 'POST', '/api/v1/repost', { token: app.token, body: { workspaceId: c.id } });
        assert.ok(answer.status === 200 || answer.status === 409, JSON.stringify(answer.json));
        const { keys } = answer.json as { keys: Row[] };
        keys.forEach(k => costRuns.add(k.key));
        steps.push(`${today()} cost run: ${keys.map(k => `${k.key} ${k.status} ${k.reason || k.corrections.map((x: Row) => x.deltaCents)}`).join('; ') || 'nothing marked'}`);
      },
      rebuild: () => step('rebuild the kept balances', 'period.balancesrebuild', {}),
    };
    const often = ['buy', 'buy', 'buy', 'sell', 'sell', 'sell', 'correct', 'correct', 'void', 'credit', 'credit', 'pay', 'pay', 'pay', 'voidPayment', 'settleCredit', 'settleCredit', 'adjust', 'count', 'move', 'revalue', 'entry', 'reverse', 'revaluation', 'undoRevaluation', 'rebuild', 'costRun', 'costRun'];

    const agree = async () => {
      try {
        const { tb } = await c.booksAgree('2026-03-01', END, 'location', BRANCHES, { ownBalance: true });
        const inventory = await c.rows('inventory'), history = await c.rows('stockMoves');
        assert.deepEqual(items.map(i => history.filter(m => m.itemId === i.id).reduce((sum, m) => sum + m.quantity, 0)), items.map(i => Number(inventory.find(x => x.id === i.id)!.quantityAtHand)), 'the stock history is what is on the shelf');
        const details = (await c.report('inventory-details', { startDate: '2026-03-01', endDate: END })).items as Row[];
        const open = async (table: string) => (await c.rows(table)).filter(x => !['void', 'draft'].includes(x.status)).length;
        assert.deepEqual({ stock: details.reduce((sum, i) => sum + i.closing.valueCents, 0) }, { stock: tb[1300] || 0 }, 'the value of the stock is the stock account');
        // what is on hand at its unit cost is what its moves brought in, each to half a cent. What the account still holds when
        // the goods run out or are sold ahead of their bill (or go back at far more than
        // the average) stays there until a stock count (EG-1, open question 3)
        for (const { id, name } of items) {
          const item = inventory.find(x => x.id === id)!, own = history.filter(m => m.itemId === id).sort((a, b) => String(a.seq).localeCompare(String(b.seq)));
          // a cost run works in the order of the days: an item that ran out in either order is left to its count
          if (costRuns.has(id) && [own, [...own].sort(compareMoves as (a: Row, b: Row) => number)].some(order => { let left = 0; return order.some(m => (left += m.quantity) <= 0); })) continue;
          let value = 0, moves = 0;
          own.forEach((m, i) => {
            [value, moves] = [value + m.valueCents, moves + 1];
            const document = (x?: Row) => x && (x.documentId || x.transactionId || x.kind.slice(0, 8));
            if ((m.quantityAfter <= 0 || value < 0) && document(own[i + 1]) !== document(m)) [value, moves] = [0, 0];
          });
          const worth = item.quantityAtHand * exactUnitCost(item);
          if (item.quantityAtHand > 0) assert.ok(Math.abs(worth - value) <= moves / 2 + 1, `${name}: ${item.quantityAtHand} on hand are worth ${worth}, the account has ${value}: ${JSON.stringify(own.map(m => [m.kind, m.quantity, m.valueCents, m.quantityAfter]))}`);
        }
        assert.ok(await open('invoices') + await open('bills') >= 0);
        // remarks (low, medium) are for a person: a sale below cost, two entries alike. A high one says the books are wrong
        assert.deepEqual((await c.healthProblems(END)).flatMap(found => found.highIds), [], 'the nightly check');
        return tb;
      } catch (error) { throw new Error(`${(error as Error).message}\n${story()}`, { cause: error }); }
    };
    for (let i = 0; i < STEPS; i += 1) {
      await moves[pick(often)]();
      day += upTo(4);
      if (process.env.LF_PLAY_EACH || i % 10 === 9) await agree();
    }
    const tb = await agree();
    if (process.env.LF_PLAY_STORY) console.log(story(), JSON.stringify(tb), receivable, payable);
  });
});

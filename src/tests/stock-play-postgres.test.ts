/**
 * Stock played in a random order against the real program: bought, sold, sent back both ways, moved between two warehouses,
 * counted, written off, revalued, freight landed on it, documents corrected, voided and dated back, in euro, yen and dinar
 * books and with documents in other currencies. Nothing here knows how a cost is worked out. It knows what must hold whatever
 * the order was:
 *   after every step   no step ends in a server error; an item's count is the sum of its history; the history is worth what the
 *                      Inventory account says; an item is worth its count at its average cost, to the cent, so nothing on hand
 *                      is worth nothing; a removed card is back as it was once its stock moves; every entry balances, as a whole and for each warehouse
 *   on any day         the stock of that day is worth what the books of that day say
 *   at the end         the reports agree with each other, for the company and for each warehouse; with everything counted to
 *                      zero nothing is left in the Inventory account
 * Goods sold before they came in went out at a guess, and a bill undone after its goods were sold leaves their cost behind.
 * Such an item's average cannot be right, so it is left out of the average check until the repost or a revaluation mends it,
 * and mending it must work.
 * A failure prints the seed and the steps, so the same play can be repeated: LF_PLAY_SEED=7 runs only that one (7,8,9 those
 * three); LF_PLAY_STORY=1 prints the steps of a play that passes too.
 */
import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { unitCostMicroCentsOf, valueOfUnits } from '../lib/averageCost';
import { computeInventoryValuation } from '../server/reports/itemReports';
import { checkStockAgainstBooks } from '../areas/stock/domain/stockInvariants';
import { compareMoves } from '../lib/stockMoves';
import { lineAmount } from '../lib/txFilters';
import { startCompanies, type Companies, type Company, type DocumentLine, type Row } from './helpers/companyJourney';

const PLACES = ['Dock Four', 'Canal Yard'];
const SEEDS = process.env.LF_PLAY_SEED ? process.env.LF_PLAY_SEED.split(',').map(Number) : [1, 2, 3, 4, 5, 6];
const STEPS = Number(process.env.LF_PLAY_STEPS) || 30;
type Money = { currency: string; exchangeRate?: number };
const BOOKS: Array<{ books: string; money: Money[]; price: number }> = [
  { books: 'EUR', price: 4_000, money: [{ currency: 'EUR' }, { currency: 'USD', exchangeRate: 0.9137 }, { currency: 'JPY', exchangeRate: 0.0061 }] },
  { books: 'JPY', price: 700, money: [{ currency: 'JPY' }, { currency: 'USD', exchangeRate: 151.37 }] },
  { books: 'KWD', price: 9_000, money: [{ currency: 'KWD' }, { currency: 'EUR', exchangeRate: 0.3347 }] },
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
const sum = (list: number[]) => list.reduce((a, b) => a + b, 0);
const near = (n: number) => Math.round(n * 1e6) / 1e6;

describe('stock in a random order says the same everywhere', { skip: !process.env.LF_TEST_DATABASE_URL && 'LF_TEST_DATABASE_URL not set' }, () => {
  let app: Companies;
  beforeEach(async () => { app = await startCompanies('stock-play'); });
  afterEach(async () => { await app?.stop(); });

  for (const seed of SEEDS) test(`play ${seed}`, { timeout: 240_000 }, async () => {
    const { next, upTo, pick } = dice(seed);
    const { books, money: currencies, price } = BOOKS[(seed - 1) % BOOKS.length];
    // the owner's choice: moving stock moves its value too, so that each warehouse's Inventory is what stands in it
    const valueMoves = seed % 2 === 0;
    const c: Company = await app.company({ name: `Reed & Lantern ${seed}`, kinds: ['multi_brand_ecommerce'], currency: books, timezone: 'Europe/Dublin', labels: { location: { values: PLACES, ownBalance: true } } });
    await c.importRows('customers', [{ name: 'Acme' }]);
    await c.importRows('vendors', [{ name: 'Claywork' }]);
    await c.importRows('items', ['Lantern', 'Kite', 'Bell'].map(name => ({ name, sku: name.slice(0, 3).toUpperCase() })));
    await c.addAccount('1390', 'Stock between warehouses', 'asset', 'Other');
    await c.addAccount('5990', 'Stock differences', 'expense', 'Expense');
    if (valueMoves) await c.run('inventory.stockpolicy', { stockMovesAccountId: c.account('1390') });
    const customerId = await c.idOf('customers', 'Acme'), vendorId = await c.idOf('vendors', 'Claywork');
    const inventoryAccountId = c.account('1300'), offsetAccountId = c.account('5990');
    const itemIds = (await c.rows('inventory')).sort((a, b) => a.name.localeCompare(b.name)).map(i => i.id as string);

    const steps: string[] = [];
    const story = () => `seed ${seed} (${books}${valueMoves ? ', the value moves with the stock' : ''}):\n  ${steps.join('\n  ')}`;
    let day = 1, number = 0;
    const dateOf = (n: number) => `2026-${String(3 + Math.floor((n - 1) / 28)).padStart(2, '0')}-${String(1 + (n - 1) % 28).padStart(2, '0')}`;
    /** Mostly today, sometimes some days back: a document entered late. */
    const someDay = () => dateOf(next() < 0.2 ? Math.max(1, day - upTo(12)) : day);
    const nameOf = (id: string) => itemNames.get(id) || id;
    const itemNames = new Map((await c.rows('inventory')).map(i => [i.id as string, i.name as string]));

    const step = async (what: string, name: string, input: Row): Promise<Row | null> => {
      const answer = await c.refused(name, input);
      steps.push(`${what}: ${answer.status < 300 ? 'done' : `${answer.status} ${String(answer.body?.message ?? answer.body?.error ?? '')}`}`);
      assert.ok(answer.status < 500 && answer.status !== 429, `a step failed (${answer.status})\n${story()}`);
      return answer.status < 300 ? (answer.body.data ?? answer.body) as Row : null;
    };

    const checked = new Set<string>(), unsure = new Set<string>(), seen = new Map<string, number>();
    /** Whether these moves of an item leave it without a true average: below zero, or its goods gone and a value left. */
    const noAverage = (list: Row[], before: Row[] = []): boolean => {
      let quantity = near(sum(before.map(m => m.quantity))), value = sum(before.map(m => m.valueCents));
      return list.some(m => {
        quantity = near(quantity + m.quantity); value += m.valueCents;
        return !m.kind.startsWith('transfer-') && (quantity < 0 || value < 0 || (quantity === 0 && value !== 0 && /^purchase-|-reversal$/.test(m.kind)));
      });
    };
    /** What must hold after every step. */
    const holds = async () => {
      const [entries, moves, items] = await Promise.all([c.rows('transactions'), c.rows('stockMoves'), c.rows('inventory')]);
      for (const entry of entries) {
        if (checked.has(entry.id)) continue;
        checked.add(entry.id);
        const lines = (entry.lines as Row[]).map(l => ({ place: l.dimensions?.location, cents: lineAmount(l as never, entry as never, books) }));
        for (const place of [undefined, ...PLACES]) {
          assert.equal(sum(lines.filter(l => place === undefined || l.place === place).map(l => l.cents)), 0, `"${entry.description}" (${entry.metadata?.type}) balances${place ? ` for ${place}` : ''}: ${JSON.stringify(lines)}\n${story()}`);
        }
      }
      const posted = (of: Row[], place?: string) => sum(of.flatMap(t => (t.lines as Row[]).filter(l => l.accountId === inventoryAccountId && (place === undefined || l.dimensions?.location === place)).map(l => lineAmount(l as never, t as never, books))));
      // never more back than was sold on that line, or sent back than was bought on it
      const documents = Object.fromEntries(await Promise.all(['invoices', 'creditNotes', 'bills', 'vendorCredits'].map(async table => [table, (await c.rows(table)).filter(d => d.status !== 'void')] as const)));
      const back = (table: string, link: string, of: Row, isLine: (g: Row) => boolean) => sum(documents[table].filter(d => d[link] === of.id).flatMap(d => d.returnedGoods as Row[]).filter(isLine).map(g => g.quantity));
      for (const i of documents.invoices) for (const l of i.items) assert.ok(back('creditNotes', 'invoiceId', i, g => g.invoiceLineId === l.id) <= l.quantity, `${i.number}: more ${nameOf(l.itemId)} came back than were sold\n${story()}`);
      for (const b of documents.bills) b.splits.forEach((l: Row, at: number) => assert.ok(back('vendorCredits', 'billId', b, g => g.billLine === at) <= l.quantity, `${b.number}: more ${nameOf(l.itemId)} went back than came in\n${story()}`));
      const live = entries.filter(t => t.status !== 'void');
      // a card that was removed had nothing on hand, and it is back as soon as its stock moves
      for (const id of itemIds.filter(x => !items.some(i => i.id === x))) assert.equal(near(sum(moves.filter(m => m.itemId === id).map(m => m.quantity))), 0, `${nameOf(id)} has stock and no card\n${story()}`);
      for (const item of items) {
        assert.equal(item.name, nameOf(item.id), `the card is as it was\n${story()}`);
        const own = moves.filter(m => m.itemId === item.id);
        const onHand = Number(item.quantityAtHand) || 0, worth = sum(own.map(m => m.valueCents));
        assert.equal(near(sum(own.map(m => m.quantity))), onHand, `${item.name}: the count is its history\n${story()}`);
        // the history as it was written: from when on is there no true average?
        const written = [...own].sort((a, b) => String(a.seq).localeCompare(String(b.seq)));
        const start = seen.get(item.id) || 0;
        if (noAverage(written.slice(start), written.slice(0, start))) unsure.add(item.id);
        seen.set(item.id, written.length);
        if (!unsure.has(item.id)) assert.equal(worth, valueOfUnits(onHand, unitCostMicroCentsOf(item)), `${item.name}: ${onHand} at ${item.unitCostCents} (${item.unitCostMicroCents}) is what the books carry\n${story()}`);
      }
      assert.equal(sum(moves.map(m => m.valueCents)), posted(live), `the stock history and the Inventory account\n${story()}`);
      if (valueMoves) for (const place of PLACES) {
        assert.equal(sum(moves.filter(m => m.locationId === place).map(m => m.valueCents)), posted(live, place), `${place}: its stock history and its Inventory\n${story()}`);
      }
    };

    const open = async (table: string) => (await c.rows(table)).filter(d => d.status !== 'void');
    const linesFor = (code: string, rate: Money): DocumentLine[] => itemIds.filter(() => next() < 0.55).map(itemId => {
      const quantity = upTo(12), each = Math.max(1, Math.round(price * (0.4 + next()) / (rate.exchangeRate ? rate.exchangeRate * 10 ** (digits(books) - digits(rate.currency)) : 1)));
      // the price of a lot, not of one: 7 for 100.00 has no whole unit cost
      const amount = quantity * each + (next() < 0.5 ? upTo(quantity) : 0);
      return [code, amount, { location: pick(PLACES) }, { itemId, quantity, ...(code === '4000' ? { rateCents: amount / quantity } : {}) }];
    });
    const told = (lines: DocumentLine[]) => lines.map(l => `${(l[3] as Row).quantity} ${nameOf((l[3] as Row).itemId)} for ${l[1]} ${l[2]?.location}`).join(', ');

    const moves: Record<string, () => Promise<unknown>> = {
      buy: async () => {
        const rate = pick(currencies), lines = linesFor('1300', rate), date = someDay();
        if (!lines.length) return;
        steps.push(`bill B-${++number} on ${date} ${rate.currency}: ${told(lines)}`);
        await c.bill(`B-${number}`, 'Claywork', date, '2026-12-31', lines, rate);
      },
      sell: async () => {
        const rate = pick(currencies), lines = linesFor('4000', rate), date = someDay();
        if (!lines.length) return;
        steps.push(`invoice I-${++number} on ${date} ${rate.currency}: ${told(lines)}`);
        await c.invoice(`I-${number}`, 'Acme', date, '2026-12-31', lines, rate);
      },
      customerSendsBack: async () => {
        const invoice = pick(await open('invoices'));
        if (!invoice) return;
        const line = pick(invoice.items as Row[]), quantity = upTo(line.quantity);
        const amountCents = Math.max(1, Math.floor(line.amountCents * quantity / line.quantity)), docId = `${c.id}_CN-${++number}`;
        await step(`credit note CN-${number}: ${quantity} ${nameOf(line.itemId)} of ${invoice.number} come back`, 'document.post', { action: 'create', collection: 'creditNotes', docId, data: { number: `CN-${number}`, customerId, customerName: 'Acme', invoiceId: invoice.id, date: dateOf(day), status: 'open', currency: invoice.currency, ...(invoice.exchangeRate ? { exchangeRate: invoice.exchangeRate } : {}), amountCents, remainingCents: amountCents, returnedGoods: [{ invoiceLineId: line.id, itemId: line.itemId, quantity }] } });
      },
      sendBack: async () => {
        const bill = pick(await open('bills'));
        if (!bill) return;
        const billLine = Math.floor(next() * bill.splits.length), line = bill.splits[billLine], quantity = upTo(line.quantity);
        const amountCents = Math.max(1, Math.floor(line.amountCents * quantity / line.quantity)), docId = `${c.id}_VC-${++number}`;
        await step(`vendor credit VC-${number}: ${quantity} ${nameOf(line.itemId)} of ${bill.number} go back`, 'document.post', { action: 'create', collection: 'vendorCredits', docId, data: { number: `VC-${number}`, vendorId, vendorName: 'Claywork', billId: bill.id, date: dateOf(day), status: 'open', currency: bill.currency, ...(bill.exchangeRate ? { exchangeRate: bill.exchangeRate } : {}), amountCents, remainingCents: amountCents, returnedGoods: [{ billLine, itemId: line.itemId, quantity, valueCents: amountCents }] } });
      },
      move: async () => {
        const [from, to] = next() < 0.5 ? PLACES : [PLACES[1], PLACES[0]], itemId = pick(itemIds);
        const there = near(sum((await c.rows('stockMoves')).filter(m => m.itemId === itemId && m.locationId === from).map(m => m.quantity)));
        if (there <= 0) return;
        const quantity = next() < 0.4 ? there : upTo(Math.ceil(there));
        await step(`move ${quantity} ${nameOf(itemId)} ${from} to ${to}`, 'inventory.transfer', { itemId, from, to, quantity, date: dateOf(day) });
      },
      adjust: async () => {
        const itemId = pick(itemIds), less = next() < 0.5;
        const change = less ? -upTo(4) : upTo(6);
        await step(`adjust ${nameOf(itemId)} by ${change}`, 'inventory.adjust', { itemId, quantityChange: change, ...(less || next() < 0.3 ? {} : { unitCostCents: upTo(price) }), inventoryAccountId, offsetAccountId, date: dateOf(day), locationId: pick(PLACES) });
      },
      count: async () => {
        const place = pick(PLACES), counts = itemIds.filter(() => next() < 0.6).map(itemId => ({ itemId, counted: upTo(15) - 1 }));
        if (counts.length) await step(`count ${place}: ${counts.map(x => `${nameOf(x.itemId)} ${x.counted}`).join(', ')}`, 'inventory.count', { counts, inventoryAccountId, offsetAccountId, date: dateOf(day), locationId: place });
      },
      revalue: async () => {
        const itemId = pick(itemIds), newUnitCostCents = upTo(price);
        await step(`revalue ${nameOf(itemId)} to ${newUnitCostCents}`, 'inventory.revalue', { itemId, newUnitCostCents, inventoryAccountId, offsetAccountId, reason: 'New price list', requestId: `reval-${seed}-${++number}`, date: dateOf(day) });
      },
      land: async () => {
        const bills = (await open('bills')).filter(() => next() < 0.5).slice(0, 3);
        if (!bills.length) return;
        const amountCents = upTo(price);
        await step(`land ${amountCents} on ${bills.map(b => b.number).join(', ')}`, 'inventory.landedcost', { charge: { kind: 'manual', amountCents, accountId: offsetAccountId, allocationId: `landed-${seed}-${++number}` }, receiptBillIds: bills.map(b => b.id), basis: pick(['value', 'quantity']), date: dateOf(day) });
      },
      undoLanding: async () => {
        const entry = pick((await c.rows('transactions')).filter(t => String(t.metadata?.type).includes('landed') && !t.reversalEventId && !t.metadata?.reversesTxId));
        if (entry) await step(`undo the landed cost "${entry.description}"`, 'inventory.landedcostundo', { entryId: entry.id });
      },
      correct: async () => {
        const [collection, part] = pick([['bills', 'splits'], ['invoices', 'items']] as const), document = pick(await open(collection));
        if (!document) return;
        const at = Math.floor(next() * document[part].length), line = document[part][at];
        const quantity = next() < 0.5 ? line.quantity : upTo(12), amountCents = next() < 0.5 ? line.amountCents : line.amountCents + upTo(price), dimensions = { location: pick(PLACES) };
        await step(`correct ${document.number}: ${nameOf(line.itemId)} ${line.quantity} for ${line.amountCents} ${line.dimensions?.location} to ${quantity} for ${amountCents} ${dimensions.location}`, 'document.post', { action: 'update', collection, docId: document.id, data: {
          ...document, amountCents: document.amountCents - line.amountCents + amountCents,
          [part]: document[part].map((l: Row, i: number) => (i === at ? { ...l, quantity, amountCents, dimensions, ...(l.rateCents ? { rateCents: amountCents / quantity } : {}) } : l)),
        } });
      },
      removeCard: async () => {
        const items = await c.rows('inventory'), item = items.find(i => !i.quantityAtHand) || pick(items);
        if (!item) return;
        if (item.quantityAtHand) await step(`${item.name} is sold out: count nothing`, 'inventory.count', { counts: [{ itemId: item.id, counted: 0 }], inventoryAccountId, offsetAccountId, date: dateOf(day) });
        const byRecord = next() < 0.5;
        await step(`remove the card of ${item.name}`, byRecord ? 'record.delete' : 'inventoryitem.delete', { ...(byRecord ? { collection: 'inventory' } : {}), id: item.id });
      },
      sellByHand: async () => {
        const item = pick((await c.rows('inventory')).filter(i => i.quantityAtHand > 0));
        if (!item) return;
        const quantitySold = upTo(item.quantityAtHand);
        await step(`cost of ${quantitySold} ${item.name} by hand`, 'inventory.cogs', { itemId: item.id, quantitySold, inventoryAccountId, cogsAccountId: c.account('5000'), date: dateOf(day) });
      },
      repost: async () => {
        const answer = await fetch(`${app.base}/api/v1/repost`, { method: 'POST', headers: { Authorization: `Bearer ${app.token}`, 'Content-Type': 'application/json', 'X-LedgerFlow-Request': '1' }, body: JSON.stringify({ workspaceId: c.id }) });
        const { keys = [], error } = await answer.json() as Row;
        steps.push(`repost: ${answer.status} ${error || ''} ${keys.map((k: Row) => `${k.name} ${k.status} (${k.posted} corrected, ${k.notCorrected.length} not)`).join(', ')}`);
        assert.ok(answer.status === 200 || answer.status === 409, `the repost answers\n${story()}`);
        const history = await c.rows('stockMoves');
        for (const k of keys) {
          // by the moves' dates, each with the corrections of its cost
          const own = history.filter(m => m.itemId === k.key);
          const dated = own.filter(m => m.kind !== 'cost-repost').sort(compareMoves as never)
            .map(m => ({ ...m, valueCents: m.valueCents + sum(own.filter(x => x.kind === 'cost-repost' && x.correctsTxId === m.transactionId).map(x => x.valueCents)) }));
          if (k.status !== 'clean' || k.notCorrected.length || noAverage(dated)) unsure.add(k.key);
          else unsure.delete(k.key);
        }
      },
      void: async () => {
        const collection = pick(['bills', 'invoices', 'creditNotes', 'vendorCredits']), document = pick(await open(collection));
        if (document) await step(`void ${document.number}`, 'document.post', { action: 'update', collection, docId: document.id, data: { ...document, status: 'void' } });
      },
    };
    const often = ['buy', 'buy', 'buy', 'sell', 'sell', 'sell', 'customerSendsBack', 'sendBack', 'move', 'move', 'adjust', 'count', 'revalue', 'land', 'undoLanding', 'correct', 'correct', 'void', 'sellByHand', 'repost', 'removeCard'];
    await moves.buy();
    for (let i = 0; i < STEPS; i += 1) {
      await moves[pick(often)]();
      await holds();
      day += upTo(3) - 1;
    }
    // on any day: what the stock of that day was worth is what the books of that day say
    const [history, entries, accounts] = await Promise.all([c.rows('stockMoves'), c.rows('transactions'), c.rows('chartAccounts')]);
    for (const n of [1, Math.ceil(day / 3), Math.ceil(day / 2), day]) {
      const that = checkStockAgainstBooks({ asOf: dateOf(n), moves: history as never, entries: entries as never, accounts: accounts as never, currency: books });
      assert.ok(that.ok, `${that.message}\n${story()}`);
    }

    const cards = new Set((await c.rows('inventory')).map(i => i.id as string));
    // mending what no average could say: count it, repost it, and revalue what is still not worth its count
    const last = dateOf(day);
    for (const itemId of itemIds.filter(id => !cards.has(id))) await c.bill(`B-${++number}`, 'Claywork', last, '2026-12-31', [['1300', price, { location: PLACES[0] }, { itemId, quantity: 1 }]], currencies[0]);
    await step('count 5 of each', 'inventory.count', { counts: itemIds.map(itemId => ({ itemId, counted: 5 })), inventoryAccountId, offsetAccountId, date: last });
    await moves.repost();
    await holds();
    for (const item of await c.rows('inventory')) {
      if (!unsure.has(item.id) || !item.quantityAtHand) continue;
      await step(`revalue ${item.name}`, 'inventory.revalue', { itemId: item.id, newUnitCostCents: price, inventoryAccountId, offsetAccountId, reason: 'Counted', requestId: `mend-${seed}-${item.id}`, date: last });
    }
    unsure.clear();
    await holds();
    await c.booksAgree('2026-01-01', '2026-12-31', 'location', PLACES, { ownBalance: true });
    // the Inventory Valuation report compares the items with the books: no difference, to the cent
    const report = computeInventoryValuation(await c.rows('inventory') as never, accounts as never, await c.rows('transactions') as never, '2026-12-31', false, books);
    assert.equal(report.differenceCents, 0, `Inventory Valuation and the books: ${JSON.stringify(report.rows)}\n${story()}`);
    await step('count nothing anywhere', 'inventory.count', { counts: itemIds.map(itemId => ({ itemId, counted: 0 })), inventoryAccountId, offsetAccountId, date: last });
    await holds();
    assert.equal((await c.trialBalance('2026-12-31'))['1300'] || 0, 0, `nothing on hand, nothing in Inventory\n${story()}`);
    if (process.env.LF_PLAY_STORY) console.log(story());
  });
});

function digits(currency: string): number { return currency === 'JPY' ? 0 : currency === 'KWD' ? 3 : 2; }

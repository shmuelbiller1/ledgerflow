/**
 * Quotes and orders (K-04, V-09, BF-08) in a random order against the real program: quotes written, accepted, declined,
 * turned into an invoice whole or in parts (a percentage, an amount, a milestone, so many units, the rest), by two people at
 * the same moment, the invoices sent, voided and deleted again, in books and customers' currencies with two decimals, none
 * and three. The test builds each part the way the screen does and keeps its own list of what every order was billed.
 *
 *   after every step  an order is never billed above its total, no line above what was agreed and none below nothing;
 *                     a milestone schedule of 100% can always be billed to the end, and ends exactly at the total;
 *                     the books hold the sent invoices and nothing of the drafts
 * A failure prints the seed and the steps: LF_PLAY_SEED=7 plays only that one, LF_PLAY_STORY=1 prints a play that passes.
 */
import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { convertEstimateToInvoice } from '../lib/estimateConverter';
import { hasItemLines, orderLineProgress, orderPartInvoice, orderProgress, orderStage, partCents, partLabel, partProblem, resolvePart, type OrderPart } from '../lib/salesOrders';
import type { Estimate, Invoice } from '../types';
import { startCompanies, type Companies, type Row } from './helpers/companyJourney';
import { dice, playsOf } from './helpers/dice';

const BOOKS = [{ books: 'USD', other: 'JPY', rate: 0.0067 }, { books: 'JPY', other: 'KWD', rate: 493.1 }, { books: 'KWD', other: 'EUR', rate: 0.3344 }];
const STEPS = Number(process.env.LF_PLAY_STEPS) || 40;
const SCHEDULES = [[30, 40, 30], [50, 25, 25], [33.33, 33.33, 33.34], [10, 15, 25, 50], [12.5, 12.5, 12.5, 12.5, 50]];
const sum = (list: readonly number[]) => list.reduce((a, b) => a + b, 0);

describe('quotes and orders in a random order', { skip: !process.env.LF_TEST_DATABASE_URL && 'LF_TEST_DATABASE_URL not set' }, () => {
  let app: Companies;
  beforeEach(async () => { app = await startCompanies('orders-play'); });
  afterEach(async () => { await app?.stop(); });

  for (const seed of playsOf([1, 2, 3, 4, 5, 6])) test(`play ${seed}`, { timeout: 240_000 }, async () => {
    const { next, upTo, pick } = dice(seed);
    const { books, other, rate } = BOOKS[seed % BOOKS.length];
    const c = await app.company({ name: `Harrow & Wren ${seed}`, kinds: ['multi_brand_ecommerce'], currency: books, timezone: 'Europe/Dublin', labels: { location: { values: ['North'] } } });
    await c.importRows('customers', [{ name: 'Acme' }]);
    await c.importRows('items', ['Bell', 'Kite'].map(name => ({ name, sku: name.toUpperCase() })));
    const customerId = await c.idOf('customers', 'Acme');
    const itemIds = (await c.rows('inventory')).map(i => i.id as string);
    const steps: string[] = [], count: Record<string, number> = {};
    const story = () => `seed ${seed}, ${books} and ${other}:\n  ${steps.join('\n  ')}`;
    let number = 0;
    const ask = async (what: string, name: string, input: Row): Promise<Row | null> => {
      const answer = await c.refused(name, input), ok = answer.status < 300;
      steps.push(`${what}: ${ok ? 'done' : `${answer.status} ${String(answer.body?.message ?? answer.body?.error ?? '')}`}`);
      assert.ok(answer.status < 500, `a step failed\n${story()}`);
      const key = `${what.split(' ')[0]} ${ok ? 'done' : 'refused'}`;
      count[key] = (count[key] ?? 0) + 1;
      return ok ? (answer.body.data ?? answer.body) as Row : null;
    };
    const quotes = async () => (await c.rows('estimates')) as unknown as Array<Estimate & { currency: string }>;
    const invoices = async () => (await c.rows('invoices')) as unknown as Invoice[];
    const live = (list: Invoice[], est: { id: string }) => list.filter(i => i.metadata?.convertedFromEstimateId === est.id && i.status !== 'void');
    const day = () => `2026-0${upTo(6)}-${String(upTo(28)).padStart(2, '0')}`;
    const stamped = (invoice: Row, est: { currency: string }): Row => ({ ...invoice, id: `${c.id}_inv${++number}`, number: `INV-${number}`, currency: est.currency });

    /** One part, built as the screen builds it. A part the screen itself would not offer is not sent. */
    const partOf = (est: Estimate & { currency: string }, all: Invoice[], chosen: OrderPart) => {
      const progress = orderProgress(est, all), part = resolvePart(chosen, est, progress), problem = partProblem(part, progress, est);
      if (problem) return { problem };
      const cents = partCents(part, progress, est);
      return { cents, input: { id: est.id, partCents: cents, invoice: stamped(orderPartInvoice(est, progress, cents, partLabel(part, est, progress), part), est) } };
    };
    const orders = async () => (await quotes()).filter(q => ['accepted', 'converted'].includes(q.status) && q.orderedAt);

    const moves: Record<string, () => Promise<unknown>> = {
      quote: async () => {
        const stock = next() < 0.4, currency = next() < 0.6 ? books : other;
        const lines = Array.from({ length: upTo(4) }, (_, i) => {
          const quantity = stock ? pick([1, 2, 3, 7, 2.5]) : upTo(3), unitPriceCents = upTo(4_000);
          return { ...(stock && next() < 0.8 ? { itemId: pick(itemIds) } : {}), description: `Work ${i + 1}`, quantity, unitPriceCents, amountCents: Math.round(quantity * unitPriceCents) };
        });
        const schedule = !lines.some(l => 'itemId' in l) && next() < 0.7 ? pick(SCHEDULES) : [];
        await ask(`quote Q${++number} ${currency} ${lines.map(l => `${l.quantity}x${l.unitPriceCents}${'itemId' in l ? ' stock' : ''}`).join(' + ')} ${schedule.join('/')}`, 'estimate.save', {
          number: `Q${number}`, customerId, customerName: 'Acme', date: day(), expiryDate: '2026-12-31', currency, status: 'sent', amountCents: sum(lines.map(l => l.amountCents)), lines,
          ...(schedule.length ? { milestones: schedule.map((percent, i) => ({ id: `m${i}`, label: `Step ${i + 1}`, percent })) } : {}),
        });
      },
      accept: async () => { const q = pick((await quotes()).filter(x => x.status === 'sent')); if (q) assert.ok(await ask(`accept ${q.number}`, 'estimate.status', { id: q.id, status: 'accepted' }), story()); },
      decline: async () => { const q = pick((await quotes()).filter(x => x.status === 'sent')); if (q && next() < 0.3) await ask(`decline ${q.number}`, 'estimate.status', { id: q.id, status: 'declined' }); },
      whole: async () => {
        const q = pick((await quotes()).filter(x => ['sent', 'accepted', 'declined'].includes(x.status)));
        if (!q) return;
        const { id: _id, uid: _uid, workspaceId: _ws, ...draft } = convertEstimateToInvoice({ ...q, status: 'sent' });
        const input = { id: q.id, invoice: { ...stamped(draft, q), metadata: { convertedFromEstimateId: q.id, convertedFromEstimateNumber: q.number } } };
        const billed = live(await invoices(), q).length > 0;
        assert.equal(Boolean(await ask(`whole ${q.number}`, 'estimate.convert', input)), q.status !== 'declined' && !billed, story());
      },
      part: async () => {
        const q = pick(await orders());
        if (!q) return;
        const all = await invoices(), left = orderProgress(q, all).leftCents;
        // an order with stock is billed by units, any other by money: the dialog offers no other way
        const chosen: OrderPart = pick<OrderPart>(hasItemLines(q)
          ? [{ mode: 'rest' }, { mode: 'quantities', quantities: orderLineProgress(q, orderProgress(q, all)).map(l => (next() < 0.6 ? Math.min(l.leftQuantity, pick([1, 2, 0.5])) : 0)) }]
          : [{ mode: 'rest' }, { mode: 'percent', percent: pick([5, 10, 33.3, 50, 100]) }, { mode: 'amount', cents: upTo(Math.max(1, left)) }]);
        const part = partOf(q, all, chosen);
        if (part.input) assert.ok(await ask(`part ${q.number} ${JSON.stringify(chosen)} = ${part.cents} of ${left}`, 'estimate.convert', part.input), `what the screen offers is accepted\n${story()}`);
      },
      twice: async () => {
        const q = pick((await orders()).filter(x => x.status === 'accepted'));
        if (!q) return;
        const all = await invoices(), part = partOf(q, all, { mode: 'rest' });
        if (!part.input) return;
        const second = { ...part.input, invoice: { ...part.input.invoice, id: `${c.id}_inv${++number}`, number: `INV-${number}` } };
        const done = await Promise.all([part.input, second].map((input, i) => ask(`twice ${q.number} the rest ${part.cents}, press ${i + 1}`, 'estimate.convert', input)));
        assert.equal(done.filter(Boolean).length, 1, `the rest is billed once\n${story()}`);
      },
      // the schedule from its first open step to its last: 100% must be the whole order, whatever its total
      milestones: async () => {
        const q = pick((await orders()).filter(x => x.milestones?.length && live([], x).length === 0));
        if (!q || live(await invoices(), q).length) return;
        for (const m of q.milestones!) {
          const part = partOf(q, await invoices(), { mode: 'percent', percent: m.percent });
          assert.ok(part.input, `milestone ${m.label} of ${q.number} (${m.percent}% of ${q.amountCents}) can be billed: ${part.problem}\n${story()}`);
          assert.ok(await ask(`milestones ${q.number} ${m.percent}% = ${part.cents}`, 'estimate.convert', part.input), story());
          assert.ok(Math.abs(part.cents - q.amountCents * m.percent / 100) <= (q.milestones!.length + 1) / 2, `each step is its share\n${story()}`);
        }
        assert.equal(orderProgress(q, await invoices()).leftCents, 0, `100% leaves nothing\n${story()}`);
      },
      send: async () => {
        const draft = pick((await invoices()).filter(i => i.status === 'draft'));
        if (draft) await ask(`send ${draft.number}`, 'document.post', { action: 'update', collection: 'invoices', docId: draft.id, data: { ...draft, status: 'sent', ...(draft.currency === books ? {} : { exchangeRate: rate }) } });
      },
      void: async () => {
        const sent = pick((await invoices()).filter(i => i.status !== 'void' && i.status !== 'draft'));
        if (sent) await ask(`void ${sent.number}`, 'document.post', { action: 'update', collection: 'invoices', docId: sent.id, data: { ...sent, status: 'void' } });
      },
      delete: async () => {
        const draft = pick((await invoices()).filter(i => i.status === 'draft'));
        if (draft) await ask(`delete ${draft.number}`, 'document.post', { action: 'delete', collection: 'invoices', docId: draft.id, data: {} });
      },
    };
    moves.discard = async () => {
      const q = pick(await quotes());
      if (!q) return;
      const billed = live(await invoices(), q).length > 0;
      const done = await ask(`delete the quote ${q.number}`, 'record.delete', { collection: 'estimates', id: q.id });
      assert.equal(Boolean(done), !billed, `a quote goes only while nothing is billed of it\n${story()}`);
    };
    const often = ['discard', 'quote', 'quote', 'accept', 'accept', 'decline', 'whole', 'part', 'part', 'part', 'part', 'twice', 'milestones', 'milestones', 'send', 'send', 'send', 'void', 'delete'];

    const check = async () => {
      const all = await invoices();
      for (const q of await quotes()) {
        const mine = live(all, q), billed = sum(mine.map(i => i.amountCents));
        assert.ok(billed <= q.amountCents, `${q.number} is billed ${billed} of ${q.amountCents}\n${story()}`);
        for (const invoice of mine) {
          assert.equal(sum((invoice.items || []).map(i => i.amountCents || 0)), invoice.amountCents, `the lines of ${invoice.number} are its total\n${story()}`);
          assert.ok((invoice.items || []).every(i => (i.amountCents || 0) >= 0), `no line of ${invoice.number} is below nothing\n${story()}`);
        }
        const progress = orderProgress(q, all);
        assert.deepEqual([progress.invoicedCents, progress.leftCents], [billed, q.amountCents - billed], story());
        if (q.orderedAt && mine.every(i => i.metadata?.salesOrderPart)) for (const line of orderLineProgress(q, progress)) {
          assert.ok(line.invoicedCents <= line.amountCents && line.invoicedQuantity <= (line.itemId ? line.quantity : Infinity), `${q.number}, ${line.description}: ${line.invoicedCents} of ${line.amountCents}\n${story()}`);
        }
        if (q.orderedAt && q.status !== 'declined') assert.equal(orderStage(q, progress), billed >= q.amountCents ? 'invoiced' : billed > 0 ? 'partly invoiced' : 'order', story());
      }
      // the books: the invoices sent, in the books' currency, and nothing of a draft
      const tb = await c.trialBalance('2026-12-31'), receivable = tb[c.codeOf('Receivables')] ?? 0;
      const digits = (code: string) => ({ JPY: 0, KWD: 3 } as Record<string, number>)[code] ?? 2;
      const owed = sum(all.filter(i => i.status !== 'void' && i.status !== 'draft').map(i => (i.currency === books ? i.amountCents : Math.round(i.amountCents * rate * 10 ** (digits(books) - digits(other))))));
      assert.equal(receivable, owed, `what customers owe\n${story()}`);
    };
    for (let i = 0; i < STEPS; i++) {
      await moves[i < 3 ? 'quote' : i < 5 ? 'accept' : pick(often)]();
      await check();
    }
    if (process.env.LF_PLAY_STORY) console.log(story(), JSON.stringify(count));
  });
});

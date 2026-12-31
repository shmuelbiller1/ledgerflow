/**
 * Jobs played in a random order against the real program: invoices with several jobs on them (goods, hours, tax inside the
 * price, a discount, another currency, part of it kept back), credit notes, goods sent back, bills shared between jobs,
 * suppliers' credits, payments, entries by hand and lines split by weight, and all of it corrected, voided or reversed, in
 * euro, yen and dinar books. Nothing here knows how a report is calculated. It knows what must hold whatever the order was:
 *   after every step  for any range of days, Profitability by project, the profit and loss by project, the profit and loss
 *                     filtered by a project and the Projects screen say the same for every job, and the jobs with what
 *                     carries no job add up to the profit and loss; what was sold by item and by customer is the income of
 *                     the invoices and credit notes; the hours billed are on their job's invoice. A job that got another name
 *                     keeps what was written under every name it had, and two jobs never have one name; of two that had one name, the older keeps what says only the name
 *   at the end        the statements and their job columns agree, as the server answers them
 * A failure prints the seed and the steps: LF_PLAY_SEED=7 runs only that one (7,8,9 those three), LF_PLAY_STEPS=45 makes
 * them longer, LF_PLAY_STORY=1 prints the steps of a play that passes too.
 */
import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { LABEL_CHOICES } from '../lib/businessPresets';
import { customerGrossProfit } from '../lib/customerGrossProfit';
import { entriesByValueCode } from '../lib/labelShares';
import { projectResults } from '../lib/projectResults';
import { scopeTransactionsToLabel } from '../lib/reportLabelScope';
import { profitByLabel } from '../server/reports/byLabel';
import { computeProfitAndLoss } from '../server/reports/computeReports';
import { loadLabelValues } from '../server/reports/labelledReports';
import { computeSalesByItem } from '../server/reports/itemReports';
import { profitabilityOver } from '../server/services/balanceService';
import { startCompanies, type Companies, type DocumentLine, type Row } from './helpers/companyJourney';
import { dice } from './helpers/dice';

const JOBS = ['Barn', 'Boathouse', 'Orchard Wall'];
const SEEDS = process.env.LF_PLAY_SEED ? process.env.LF_PLAY_SEED.split(',').map(Number) : [1, 2, 3, 4, 5, 6];
const STEPS = Number(process.env.LF_PLAY_STEPS) || 30;
const BOOKS: Array<{ books: string; price: number; money: Row[] }> = [
  { books: 'EUR', price: 40_000, money: [{ currency: 'EUR' }, { currency: 'EUR' }, { currency: 'USD', exchangeRate: 0.9137 }] },
  { books: 'JPY', price: 9_000, money: [{ currency: 'JPY' }, { currency: 'JPY' }, { currency: 'USD', exchangeRate: 151.37 }] },
  { books: 'KWD', price: 90_000, money: [{ currency: 'KWD' }, { currency: 'KWD' }, { currency: 'EUR', exchangeRate: 0.3347 }] },
];
const sum = (list: number[]) => list.reduce((a, b) => a + b, 0);

describe('jobs in a random order say the same everywhere', { skip: !process.env.LF_TEST_DATABASE_URL && 'LF_TEST_DATABASE_URL not set' }, () => {
  let app: Companies;
  beforeEach(async () => { app = await startCompanies('jobs-play'); });
  afterEach(async () => { await app?.stop(); });

  for (const seed of SEEDS) test(`play ${seed}`, { timeout: 240_000 }, async () => {
    const { next, upTo, pick } = dice(seed);
    const { books, price, money } = BOOKS[(seed - 1) % BOOKS.length];
    const c = await app.company({ name: `Hazel & Rafter ${seed}`, kinds: ['multi_brand_ecommerce'], currency: books, timezone: 'UTC', labels: { project: { values: JOBS } }, extraLabels: LABEL_CHOICES.filter(d => d.id === 'project') });
    await c.importRows('customers', [{ name: 'Fernhollow' }, { name: 'Quillfeather' }]);
    await c.importRows('vendors', [{ name: 'Saltmarsh Timber' }]);
    await c.importRows('items', [{ name: 'Beam', sku: 'BEAM' }, { name: 'Slate', sku: 'SLATE' }]);
    await c.addAccount('4900', 'Other income', 'revenue', 'Income');
    await c.addAccount('1210', 'Retainage Receivable', 'asset', 'Receivables');
    await c.addAccount('5990', 'Subcontractors', 'expense', 'Expense');
    /** every name a job had, the present one last; the first three also have a value under the label, with its first name as code */
    const jobs: Array<{ id: string; names: string[] }> = [];
    for (const name of JOBS) jobs.push({ id: (await c.run('project.create', { name, budgetLimitCents: price * 10 }) as Row).project.id, names: [name] });
    await c.run('workspace.settings', { defaultAccountMappings: { revenue: c.account('4000') } });
    const items = (await c.rows('inventory')).sort((a, b) => a.name.localeCompare(b.name)).map(i => i.id as string);
    const customers = new Map(await Promise.all(['Fernhollow', 'Quillfeather'].map(async n => [n, await c.idOf('customers', n)] as const)));
    const vendorId = await c.idOf('vendors', 'Saltmarsh Timber');
    const [taxed, bank] = [Object.values(await c.rows('chartAccounts')).find(a => a.category === 'Taxes' || /tax/i.test(a.name)), c.account('1010')];

    const steps: string[] = [];
    const story = () => `seed ${seed} (${books}):\n  ${steps.join('\n  ')}`;
    let day = 1, number = 0;
    const dateOf = (n: number) => `2026-${String(1 + Math.floor((n - 1) / 28)).padStart(2, '0')}-${String(1 + (n - 1) % 28).padStart(2, '0')}`;
    const someDay = () => dateOf(next() < 0.2 ? Math.max(1, day - upTo(20)) : day);
    const step = async (what: string, name: string, input: Row): Promise<Row | null> => {
      const answer = await c.refused(name, input);
      steps.push(`${what}: ${answer.status < 300 ? 'done' : `${answer.status} ${String(answer.body?.message ?? answer.body?.error ?? '')} ${JSON.stringify(answer.body?.details ?? '')}`}`);
      assert.ok(answer.status < 500 && answer.status !== 429, `a step failed (${answer.status})\n${story()}`);
      return answer.status < 300 ? (answer.body.data ?? answer.body) as Row : null;
    };
    const job = () => (next() < 0.8 ? { project: saidOf(pick(jobs)) } : undefined);
    /** a line may say a job by its id or by any name it had */
    const saidOf = (one: { id: string; names: string[] }) => (next() < 0.25 ? one.id : pick(one.names));
    const toldJob = (l?: Record<string, string>) => l?.project ?? 'no job';
    const amountIn = (rate: Row) => Math.max(2, Math.round(price * (0.2 + next()) / (rate.exchangeRate ? rate.exchangeRate * 10 ** (digits(books) - digits(rate.currency)) : 1)));
    const open = async (table: string) => (await c.rows(table)).filter(d => d.status !== 'void' && d.status !== 'draft').sort((a, b) => String(a.number).localeCompare(String(b.number)));

    /** The Projects screen. Long books: what is older than the entries in the browser comes from the server, kept by the code of each value. */
    const screenByCode = async () => {
      const [entries, accounts, projects] = await Promise.all(['transactions', 'chartAccounts', 'projects'].map(c.rows)) as [never[], never[], never[]];
      const saved = (await app.db.collection('dimensionNodes').where('workspaceId', '==', c.id).get()).docs.map(d => d.data()) as never[];
      const screen = projectResults(projects, entries, accounts, saved, books);
      const byCode = projectResults(projects, entriesByValueCode(entries, 'project', await loadLabelValues(app.db, c.id)), accounts, saved, books);
      for (const p of projects as Row[]) assert.deepEqual([byCode[p.id].incomeCents, byCode[p.id].expenseCents], [screen[p.id].incomeCents, screen[p.id].expenseCents], `${p.name}: by the code of its value\n${story()}`);
      return screen;
    };

    /** What must hold after every step. */
    const holds = async () => {
      const [entries, accounts, invoices, creditNotes, inventory, customerRows, projects] = await Promise.all(['transactions', 'chartAccounts', 'invoices', 'creditNotes', 'inventory', 'customers', 'projects'].map(c.rows)) as [never[], never[], Row[], Row[], never[], never[], never[]];
      const nodes = await loadLabelValues(app.db, c.id);
      const days = [upTo(day), upTo(day)].sort((a, b) => a - b).map(dateOf);
      for (const [from, to] of [['2026-01-01', '2026-12-31'], days]) {
        const profit = computeProfitAndLoss(accounts, entries, from, to, books);
        const byJob = profitByLabel(accounts, entries, 'project', from, to, books, nodes).columns;
        const { lines } = await profitabilityOver(app.db, c.id, 'project', from, to);
        const at = `${from} to ${to}`;
        for (const { id, names } of [...jobs, { id: '', names: ['Unassigned'] }]) {
          const name = names.at(-1)!, column = byJob.find(x => x.value === id || names.includes(x.value)), line = lines.find(x => x.label === name);
          assert.equal(byJob.filter(x => x.value === id || names.includes(x.value)).length, column ? 1 : 0, `${name}, ${at}: one column for the job, whichever name its lines say\n${story()}`);
          assert.deepEqual([line?.revenueCents ?? 0, line?.costCents ?? 0], [column?.income ?? 0, (column?.cogs ?? 0) + (column?.expense ?? 0)], `${name}, ${at}: Profitability by project and the profit and loss by project\n${story()}`);
          if (name === 'Unassigned') continue;
          const own = computeProfitAndLoss(accounts, scopeTransactionsToLabel(entries, { dimensionId: 'project', value: name }, nodes, books), from, to, books);
          assert.deepEqual([own.income.total, own.cogs.total, own.expense.total], [column?.income ?? 0, column?.cogs ?? 0, column?.expense ?? 0], `${name}, ${at}: the profit and loss filtered by the job and its column\n${story()}`);
        }
        assert.equal(lines.some(l => l.estimate), false, `every cost is posted, none is a guess\n${story()}`);
        assert.deepEqual([sum(lines.map(l => l.revenueCents)), sum(lines.map(l => l.costCents))], [profit.income.total, profit.cogs.total + profit.expense.total], `${at}: the jobs add up to the profit and loss\n${story()}`);
        assert.deepEqual([sum(lines.filter(l => l.label !== 'Unassigned').map(l => l.budgetCents || 0))], [price * 30]);

        // what was sold, by item and by customer, is what the invoices and the credit notes put in the income accounts
        const sales = { invoices, creditNotes, items: inventory, transactions: entries, accounts, baseCurrency: books, startDate: from, endDate: to } as never;
        const byItem = computeSalesByItem(sales).totals, byCustomer = customerGrossProfit({ ...(sales as Row), customers: customerRows } as never);
        assert.equal(sum(byCustomer.map(r => r.salesCents)), byItem.salesCents, `${at}: sales by customer and by item\n${story()}`);
        assert.equal(sum(byCustomer.map(r => r.costCents)), byItem.costCents, `${at}: their cost by customer and by item\n${story()}`);
      }
      const all = profitByLabel(accounts, entries, 'project', '1970-01-01', '2099-12-31', books, nodes).columns;
      const screen = await screenByCode();
      for (const p of projects as Row[]) {
        const { names } = jobs.find(j => j.id === p.id)!, column = all.find(x => x.value === p.id || names.includes(x.value));
        assert.equal(p.name, names.at(-1), `the job's name\n${story()}`);
        assert.deepEqual([screen[p.id].incomeCents, screen[p.id].expenseCents, screen[p.id].actualCents], [column?.income ?? 0, (column?.cogs ?? 0) + (column?.expense ?? 0), column?.netIncome ?? 0], `${p.name}: the Projects screen and the books\n${story()}`);
      }
      // the income of each live invoice is its lines without the tax inside them
      for (const t of entries as Row[]) assert.equal(sum(t.lines.map((l: Row) => l.amountCents)), 0, `"${t.description}" balances\n${story()}`);
      const mine = (id: string) => (entries as Row[]).filter(t => t.metadata?.invoiceId === id && !t.metadata?.creditNoteId && t.status !== 'void');
      const sold = computeSalesByItem({ invoices, creditNotes: [], items: inventory, transactions: entries, accounts, baseCurrency: books } as never).totals.salesCents;
      const income = new Set((accounts as Row[]).filter(a => a.type === 'income' || a.type === 'revenue').map(a => a.id));
      const posted = -sum(invoices.flatMap(i => mine(i.id)).flatMap(t => t.lines.filter((l: Row) => income.has(l.accountId)).map((l: Row) => l.baseAmountCents ?? l.amountCents)));
      assert.ok(Math.abs(sold - posted) <= invoices.length * 3, `sales by item ${sold} and what the invoices posted ${posted}\n${story()}`);
    };

    const moves: Record<string, () => Promise<unknown>> = {
      sell: async () => {
        const rate = pick(money), date = someDay(), customer = pick([...customers.keys()]), no = `I-${++number}`;
        const lines: DocumentLine[] = Array.from({ length: upTo(4) }, () => {
          const goods = next() < 0.35, quantity = goods ? upTo(4) : 1, amount = amountIn(rate) * quantity;
          return [goods || next() < 0.8 ? '4000' : '4900', amount, job(), goods ? { itemId: pick(items), quantity, rateCents: amount / quantity } : {}];
        });
        const gross = sum(lines.map(l => l[1]));
        const kind = taxed ? pick(['plain', 'plain', 'tax on top', 'tax inside', 'discount', 'kept back']) : pick(['plain', 'discount', 'kept back']);
        const tax = Math.round(gross * 0.13), less = Math.round(gross * 0.05);
        const more: Row = kind === 'tax on top' ? { taxAmountCents: tax, taxVersion: 2, taxInclusive: true } : kind === 'tax inside' ? { pricesIncludeTax: true, taxInclusive: true, taxVersion: 2, taxAmountCents: tax, amountCents: gross }
          : kind === 'discount' ? { discountCents: less, amountCents: gross - less } : kind === 'kept back' ? { retainageCents: Math.round(gross * 0.1) } : {};
        await step(`invoice ${no} to ${customer} on ${date} (${rate.currency}, ${kind}): ${lines.map(l => `${l[0]} ${l[1]} ${toldJob(l[2])}${(l[3] as Row).itemId ? ` ${(l[3] as Row).quantity} goods` : ''}`).join(', ')}`, 'document.post', { action: 'create', collection: 'invoices', docId: `${c.id}_${no}`, data: {
          number: no, customerId: customers.get(customer), customerName: customer, date, dueDate: '2026-12-31', status: 'sent', ...rate, amountCents: gross + (Number(more.taxAmountCents) || 0),
          items: lines.map(([code, amount, dimensions, line], i) => ({ id: `l${i + 1}`, description: `Line ${i + 1}`, quantity: 1, rateCents: amount, amountCents: amount, accountId: c.account(code), ...(dimensions ? { dimensions } : {}), ...line })), ...more,
        } });
      },
      buy: async () => {
        const rate = pick(money), date = someDay(), no = `B-${++number}`;
        const lines: DocumentLine[] = Array.from({ length: upTo(4) }, () => {
          const goods = next() < 0.4, quantity = upTo(9);
          return [goods ? '1300' : pick(['5990', '5000']), amountIn(rate), job(), goods ? { itemId: pick(items), quantity } : {}];
        });
        const gross = sum(lines.map(l => l[1]));
        await step(`bill ${no} on ${date} (${rate.currency}): ${lines.map(l => `${l[0]} ${l[1]} ${toldJob(l[2])}`).join(', ')}`, 'document.post', { action: 'create', collection: 'bills', docId: `${c.id}_${no}`, data: {
          number: no, vendorId, vendorName: 'Saltmarsh Timber', date, dueDate: '2026-12-31', status: 'approved', ...rate, amountCents: gross,
          splits: lines.map(([code, amountCents, dimensions, line]) => ({ accountId: c.account(code), amountCents, description: 'Line', ...(dimensions ? { dimensions } : {}), ...line })),
        } });
      },
      credit: async () => {
        const invoice = pick(await open('invoices'));
        if (!invoice) return;
        const line = pick(invoice.items as Row[]), back = line.itemId && next() < 0.7 ? { returnedGoods: [{ invoiceLineId: line.id, itemId: line.itemId, quantity: upTo(line.quantity) }] } : {};
        const amountCents = Math.max(1, Math.round((back.returnedGoods ? line.rateCents * back.returnedGoods[0].quantity : invoice.amountCents * next()) * 0.9)), no = `CN-${++number}`;
        const taxAmountCents = invoice.taxAmountCents ? Math.round(amountCents * invoice.taxAmountCents / invoice.amountCents) : 0;
        await step(`credit note ${no} of ${amountCents} on ${invoice.number}${back.returnedGoods ? ', goods back' : ''}`, 'document.post', { action: 'create', collection: 'creditNotes', docId: `${c.id}_${no}`, data: {
          number: no, customerId: invoice.customerId, customerName: invoice.customerName, invoiceId: invoice.id, date: dateOf(day), status: 'open', currency: invoice.currency, ...(invoice.exchangeRate ? { exchangeRate: invoice.exchangeRate } : {}),
          amountCents, remainingCents: amountCents, ...(taxAmountCents ? { taxAmountCents, taxInclusive: true, taxVersion: 2 } : {}), ...back,
        } });
      },
      supplierCredit: async () => {
        const bill = pick(await open('bills'));
        if (!bill) return;
        const amountCents = Math.max(1, Math.round(bill.amountCents * next() * 0.6)), no = `VC-${++number}`;
        await step(`supplier credit ${no} of ${amountCents} on ${bill.number}`, 'document.post', { action: 'create', collection: 'vendorCredits', docId: `${c.id}_${no}`, data: {
          number: no, vendorId, vendorName: 'Saltmarsh Timber', billId: bill.id, date: dateOf(day), status: 'open', currency: bill.currency, ...(bill.exchangeRate ? { exchangeRate: bill.exchangeRate } : {}), amountCents, remainingCents: amountCents,
        } });
      },
      pay: async () => {
        const invoice = pick((await open('invoices')).filter(i => i.status !== 'paid'));
        if (!invoice) return;
        const amountCents = Math.max(1, Math.round(invoice.amountCents * (next() < 0.5 ? 1 : next())));
        await step(`${invoice.customerName} pays ${amountCents} on ${invoice.number}`, 'payment.receive', { amountCents, paymentDate: dateOf(day), cashAccountId: bank, customerId: invoice.customerId, entityName: invoice.customerName, allocations: [{ documentId: invoice.id, documentType: 'invoice', amountCents }], ...(invoice.exchangeRate ? { paymentExchangeRate: Math.round(invoice.exchangeRate * (0.95 + next() / 10) * 1e4) / 1e4, paymentRateSource: 'typed' } : {}) });
      },
      voidPayment: async () => {
        const payment = pick((await c.rows('payments')).filter(p => p.status !== 'void').sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt))));
        if (payment) await step('void a payment', 'payment.void', { paymentId: payment.id, date: dateOf(day) });
      },
      entry: async () => {
        const amount = amountIn(money[0]), earned = next() < 0.4, at = job(), split = next() < 0.5;
        const parts: Row = split ? { splitAllocations: pick([[0.5, 0.5], [0.7, 0.3], [0.2, 0.3, 0.5]]).map((weight, i) => ({ dimensions: { project: saidOf(jobs[i]) }, weight })) } : at ? { dimensions: at } : {};
        const line = (code: string, amountCents: number, more: Row = {}) => ({ accountId: c.account(code), amountCents, ...more });
        const done = await step(`entry: ${earned ? 'income' : 'cost'} of ${amount}, ${JSON.stringify(parts)}`, 'journal.create', { transaction: { workspaceId: c.id, date: someDay(), description: earned ? 'Grant received' : 'Van hire', currency: books, status: 'completed', type: 'actual',
          lines: earned ? [line('1010', amount), line('4900', -amount, parts)] : [line('5990', amount, parts), line('1010', -amount)] } });
        assert.ok(done, `an entry is taken\n${story()}`);
        const kept = (await c.rows('transactions')).find(t => t.id === done.transaction.id)?.lines.find((l: Row) => l.accountId === c.account(earned ? '4900' : '5990'));
        if (split) assert.deepEqual(kept.splitAllocations.map((a: Row) => [a.dimensions?.project, a.weight]), parts.splitAllocations.map((a: Row) => [a.dimensions.project, a.weight]), `the line keeps the job of each part\n${story()}`);
      },
      reverse: async () => {
        const entry = pick((await c.rows('transactions')).filter(t => ['Grant received', 'Van hire'].includes(t.description) && !t.reversalEventId && !t.metadata?.reversesTxId).sort((a, b) => a.id.localeCompare(b.id)));
        if (entry) await step(`reverse "${entry.description}" of ${entry.date}`, 'journal.reverse', { id: entry.id, reversalDate: dateOf(day), reason: 'Entered twice' });
      },
      correct: async () => {
        const [collection, part] = pick([['bills', 'splits'], ['invoices', 'items']] as const), document = pick(await open(collection));
        if (!document || document.taxAmountCents || document.discountCents || document.retainageCents) return;
        const at = Math.floor(next() * document[part].length), line = document[part][at], dimensions = job(), amountCents = next() < 0.5 ? line.amountCents : line.amountCents + (line.quantity || 1) * upTo(price);
        const { dimensions: _d, ...bare } = line;
        await step(`correct ${document.number}: line ${at + 1} from ${line.amountCents} ${toldJob(line.dimensions)} to ${amountCents} ${toldJob(dimensions)}`, 'document.post', { action: 'update', collection, docId: document.id, data: {
          ...document, amountCents: document.amountCents - line.amountCents + amountCents,
          [part]: document[part].map((l: Row, i: number) => (i === at ? { ...bare, amountCents, ...(l.rateCents ? { rateCents: amountCents / l.quantity } : {}), ...(dimensions ? { dimensions } : {}) } : l)),
        } });
      },
      void: async () => {
        const collection = pick(['bills', 'invoices', 'creditNotes', 'vendorCredits']), document = pick(await open(collection));
        if (document) await step(`void ${document.number}`, 'document.post', { action: 'update', collection, docId: document.id, data: { ...document, status: 'void' } });
      },
      rename: async () => {
        const one = pick(jobs), names = one.names, to = pick([`Site ${++number}`, `Site ${++number}`, names[0], pick(jobs).names.at(-1)!, pick(pick(jobs).names)]);
        const answer = next() < 0.5 ? await step(`rename ${names.at(-1)} to ${to}`, 'record.save', { collection: 'projects', id: one.id, data: { name: to } })
          : await step(`rename ${names.at(-1)} to ${to}`, 'record.fields', { collection: 'projects', id: one.id, fields: { name: to } });
        assert.ok(answer, `a job can always get another name\n${story()}`);
        const got = (await c.rows('projects')).find(p => p.id === one.id)!.name as string;
        const others = jobs.filter(j => j !== one).flatMap(j => j.names);
        assert.ok(!others.includes(got) && (others.includes(to) ? /^.* \(\d+\)$/.test(got) : got === to), `it is now called "${got}"\n${story()}`);
        one.names = [...names.filter(n => n !== got), got];
      },
      relabel: async () => {
        // the value of a job gets a name of its own in Settings: whatever says that name is the job's too
        const nodes = (await app.db.collection('dimensionNodes').where('workspaceId', '==', c.id).where('dimensionId', '==', 'project').get()).docs.map(d => d.data() as Row).sort((a, b) => String(a.id).localeCompare(String(b.id)));
        const node = pick(nodes), one = node && jobs.find(j => j.id === node.id || j.names.includes(node.id) || j.names.includes(node.description)), to = `Crew ${++number}`;
        if (!one) return;
        assert.ok(await step(`the value ${node.id} (${node.description}) is called ${to}`, 'workspace.dimensionnode', { dimensionId: 'project', nodeId: node.id, fields: { description: to } }), story());
        one.names.unshift(to);
      },
      sameName: async () => {
        const name = pick(pick(jobs).names), made = (await step(`another job called ${name}`, 'project.create', { name }))!.project;
        assert.ok(!jobs.some(j => j.names.includes(made.name)), `the new job "${made.name}" has a name of its own\n${story()}`);
        jobs.push({ id: made.id, names: [made.name] });
      },
    };
    const often = ['sell', 'sell', 'sell', 'sell', 'buy', 'buy', 'buy', 'credit', 'credit', 'supplierCredit', 'pay', 'pay', 'voidPayment', 'entry', 'entry', 'reverse', 'correct', 'correct', 'void', 'rename', 'rename', 'relabel', 'sameName'];
    await moves.buy();
    if (next() < 0.6) {
      // books from before names were kept apart: two jobs of one name, both renamed, in either order. What says only the name is the older one's
      const name = 'Cellar', older = { id: (await c.run('project.create', { name }) as Row).project.id as string, names: [name] }, twin = `${c.id}_twin`, row = Object.fromEntries(Object.entries((await c.rows('projects')).find(p => p.id === older.id)!).filter(([field]) => !/budget/i.test(field)));
      await app.db.collection('projects').doc(twin).set({ ...row, id: twin, createdAt: '2099-01-01T00:00:00.000Z' });
      jobs.push(older);
      for (const [project, amountCents] of [[name, price], [twin, price * 2]] as const) assert.ok(await step(`a cost that says ${project}`, 'journal.create', { transaction: { workspaceId: c.id, date: dateOf(day), description: 'Van hire', currency: books, status: 'completed', type: 'actual', lines: [{ accountId: c.account('5990'), amountCents, dimensions: { project } }, { accountId: bank, amountCents: -amountCents }] } }));
      const apart = await screenByCode();
      assert.deepEqual([apart[older.id].expenseCents, apart[twin].expenseCents], [price, price * 2], story());
      for (const [id, to] of next() < 0.5 ? [[older.id, 'Elder'], [twin, 'Younger']] : [[twin, 'Younger'], [older.id, 'Elder']]) assert.ok(await step(`two are called ${name}: rename the ${id === twin ? 'newer' : 'older'} to ${to}`, 'record.save', { collection: 'projects', id, data: { name: to } }), story());
      older.names.push('Elder');
      jobs.push({ id: twin, names: ['Younger'] });
      await holds();
    }
    for (let i = 0; i < STEPS; i += 1) {
      await moves[pick(often)]();
      await holds();
      day += upTo(6) - 1;
    }
    await c.booksAgree('2026-01-01', '2026-12-31', 'project', jobs.map(j => j.names.at(-1)!));
    if (process.env.LF_PLAY_STORY) console.log(story());
  });
});

function digits(currency: string): number { return currency === 'JPY' ? 0 : currency === 'KWD' ? 3 : 2; }

/**
 * Tax on sales and purchases played in a random order against the real program: invoices, bills, credit notes and suppliers'
 * credits in several currencies and rates, corrected, moved to another day, voided, paid, refunded and written off; months
 * closed; returns filed. Taxes of one part and of two; in the United States a supplier's tax is part of the cost, and the state's
 * return is filed in dollars. The tax a return says is due for a month is the tax the books' own tax account took in that month,
 * to the cent, after every step; the same for a quarter, and for the parts by rate. A return that was filed never changes.
 * A failure prints the seed and the steps: LF_PLAY_SEED=7 runs only that one.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { startCompanies, type Companies, type Row } from './helpers/companyJourney';
import { prepareUsSalesTaxReturn } from '../areas/tax/domain/tax/returnsByRegistration';
import { purchaseTaxClaimable } from '../lib/tax/purchaseTax';
import { israelVatReturnWithBoxes } from '../areas/tax/domain/tax/ilVatReturn';
import { taxByRate, type TaxableDocument } from '../lib/taxReturnDocs';
import { dice, playsOf } from './helpers/dice';

const BRANCHES = ['Lane', 'Wharf', 'Dock'];
/** outside the United States Wharf, and Dock under it, have a tax number of their own; Lane, and what names no branch, uses the books' */
const NUMBERS: Record<string, string[]> = { 'vat:IL:510000001': ['Lane'], 'vat:IL:510000002': ['Wharf', 'Dock'] };
const MONTHS = ['2026-03', '2026-04', '2026-05', '2026-06'];
const last = (month: string) => new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 0)).toISOString().slice(0, 10);
const TABLES = { invoices: 1, creditNotes: -1, bills: -1, vendorCredits: 1 } as const;
type Table = keyof typeof TABLES;

describe('tax in a random order', { skip: !process.env.LF_TEST_DATABASE_URL }, () => {
  let app: Companies, played = '';
  beforeEach(async () => { app = await startCompanies('tax-play'); });
  afterEach(async () => { await app.db.pool.query('delete from public."taxReturns" where workspace_id = $1', [played]); await app.stop(); });

  for (const seed of playsOf([1, 2, 3])) test(`play ${seed}`, async () => {
    const { next, upTo, pick } = dice(seed);
    const books = pick(['EUR', 'JPY', 'GBP', 'USD']), us = books === 'USD', steps: string[] = [];
    const story = () => `seed ${seed}, books in ${books}:\n${steps.map((s, i) => `  ${i + 1}. ${s}`).join('\n')}`;
    const c = await app.company({ name: `Sorrel & Pike ${seed}`, kinds: ['multi_brand_ecommerce'], currency: books, timezone: 'UTC', labels: { location: { values: BRANCHES, ownBalance: true } } });
    played = c.id;
    await c.importRows('customers', [{ name: 'Acme' }]); await c.importRows('vendors', [{ name: 'Claywork' }]);
    const [customer, vendor] = [(await c.rows('customers'))[0], (await c.rows('vendors'))[0]];
    const taxAccount = (await c.rows('chartAccounts')).find(a => /Tax Payable/.test(a.name)) as Row, cash = c.account('1010');
    const profiles = { books: { place: { country: 'US', state: 'OH' }, registrations: [{ kind: 'sales_tax', number: '1', place: { country: 'US', state: 'OH' }, filing: 'quarterly' }] } } as never;
    const vat = (number: string) => ({ place: { country: 'IL' }, registrations: [{ kind: 'vat', number, place: { country: 'IL' } }] });
    const numbers = { books: vat('510000001'), labels: { 'location:Wharf': vat('510000002') } } as never;
    await c.run('savedlist.taxprofiles', { profiles: us ? profiles : numbers });
    if (!us) await c.run('workspace.dimensionnode', { dimensionId: 'location', nodeId: 'Dock', fields: { parentId: 'Wharf' } });
    // in every third play one document may be for branches of two numbers: it goes whole to the number of its first line
    const mixing = !us && seed % 3 === 0;
    let day = 1, number = 0, wharf = 'Wharf';
    const names = new Set(['Wharf']);
    /** a branch by its own id, or by the name it has now */
    const called = (branch: string) => (branch === 'Wharf' && next() < 0.4 ? wharf : branch);
    const closed = new Set<string>(), filed = new Map<string, { boxes: unknown }>();
    const date = () => `${MONTHS[Math.min(3, Math.floor((day - 1) / 28))]}-${String(1 + (day - 1) % 28).padStart(2, '0')}`;

    const step = async (what: string, name: string, input: Row) => {
      const answer = await c.refused(name, input);
      steps.push(`${date()} ${what}: ${answer.status < 300 ? 'done' : `${answer.status} ${String(answer.body?.message ?? answer.body?.error ?? '').slice(0, 140)}`}`);
      assert.ok(answer.status < 500, `a step failed\n${story()}`);
      return answer.status < 300;
    };
    const money = () => {
      if (next() < 0.6) return { currency: books };
      const currency = pick(['USD', 'EUR', 'JPY', 'KWD', 'GBP'].filter(x => x !== books));
      return { currency, exchangeRate: ({ USD: 0.91, EUR: 1.07, GBP: 1.19, JPY: 0.0061, KWD: 2.97 }[currency] ?? 1) * (books === 'JPY' ? 163.7 : 1) * (0.95 + next() / 10) };
    };
    const linesOf = (table: Table) => { const own = pick(Object.values(NUMBERS)); return Array.from({ length: upTo(3) }, (_, i) => {
      const amountCents = upTo(60_000);
      return { id: `l${i + 1}`, description: `Line ${i + 1}`, accountId: c.account(table === 'invoices' ? '4100' : '5200'), amountCents, quantity: 1, rateCents: amountCents, dimensions: { location: called(pick(us || mixing ? BRANCHES : own)) } };
    }); };
    /** 7% is one tax; the others are of two, as a country's and a province's */
    const partsOf = (tax: number, rate: number) => (!rate ? [] : rate === 7 ? [{ name: 'Tax A', rate, taxCents: tax }] : [{ name: 'Tax A', rate: 5, taxCents: Math.round(tax * 5 / rate) }, { name: 'Tax B', rate: rate - 5, taxCents: tax - Math.round(tax * 5 / rate) }]);
    const taxOf = (net: number, rate: number) => ({ taxVersion: 2, taxRate: rate, taxAmountCents: Math.round(net * rate / 100), amountCents: net + Math.round(net * rate / 100), taxBreakdown: partsOf(Math.round(net * rate / 100), rate) });
    const write = async (table: Table) => {
      const id = `${c.id}_T${++number}`, lines = linesOf(table), net = lines.reduce((sum, l) => sum + l.amountCents, 0), rate = pick([20, 7, 25.5, 0]);
      const amounts = taxOf(net, rate), selling = table === 'invoices' || table === 'creditNotes', credit = table === 'creditNotes' || table === 'vendorCredits';
      // a credit may be for one invoice or bill of the same party, and is then in its currency
      const of = credit && next() < 0.6 ? await some([table === 'creditNotes' ? 'invoices' : 'bills'], x => !['void', 'draft'].includes(x.status)) : undefined;
      const on = of ? { currency: of.currency, ...(of.exchangeRate ? { exchangeRate: of.exchangeRate } : {}), [selling ? 'invoiceId' : 'billId']: of.id } : money();
      await step(`${table} T${number}: ${net} + ${amounts.taxAmountCents} at ${rate}% ${JSON.stringify(on)}`, 'document.post', { action: 'create', collection: table, docId: id, data: {
        number: `T${number}`, date: date(), dueDate: '2026-12-31', ...on, ...amounts, status: credit ? 'open' : next() < 0.1 ? 'draft' : selling ? 'sent' : 'approved',
        ...(selling ? { customerId: customer.id, customerName: customer.name } : { vendorId: vendor.id, vendorName: vendor.name }),
        ...(credit ? { remainingCents: amounts.amountCents, lines: lines.map(({ rateCents: _r, quantity: _q, ...l }) => l) } : table === 'invoices' ? { items: lines } : { splits: lines }) } });
    };
    const documents = async (only: Table[] = Object.keys(TABLES) as Table[]) => (await Promise.all(only.map(async table => (await c.rows(table)).map(d => ({ ...d, table }))))).flat() as Row[];
    const save = (d: Row, what: string, change: Row) => {
      const { table, id, workspaceId: _w, createdAt: _c, updatedAt: _u, ...data } = d;
      return step(`${what} ${d.number}`, 'document.post', { action: 'update', collection: table, docId: id, data: { ...data, ...change } });
    };
    const some = async (only: Table[] | undefined, which: (d: Row) => boolean) => pick((await documents(only)).filter(which)) as Row | undefined;
    const due = (d: Row) => (['void', 'draft'].includes(d.status) ? 0 : d.amountCents - (d.amountPaidCents || 0) - (d.writtenOffCents || 0));

    const moves: Record<string, () => Promise<unknown>> = {
      invoice: () => write('invoices'), bill: () => write('bills'), creditNote: () => write('creditNotes'), vendorCredit: () => write('vendorCredits'),
      correct: async () => {
        const d = await some(['invoices', 'bills'], x => x.status !== 'void');
        if (!d) return;
        const key = d.table === 'invoices' ? 'items' : 'splits', rate = next() < 0.4 ? pick([20, 7, 25.5, 0]) : d.taxRate || 0;
        const lines = (d[key] as Row[]).map(l => { const amountCents = next() < 0.5 ? upTo(60_000) : l.amountCents; return { ...l, amountCents, ...(l.rateCents === undefined ? {} : { rateCents: amountCents }) }; });
        await save(d, `correct at ${rate}%`, { [key]: lines, ...taxOf(lines.reduce((sum, l) => sum + l.amountCents, 0), rate) });
      },
      redate: async () => { const d = await some(undefined, x => x.status !== 'void'); if (d) { const to = `${pick(MONTHS)}-${String(upTo(28)).padStart(2, '0')}`; await save(d, `move from ${d.date} to ${to}`, { date: to }); } },
      rate: async () => { const d = await some(undefined, x => x.status !== 'void' && x.currency !== books); if (d) await save(d, 'another exchange rate', { exchangeRate: d.exchangeRate * 1.013 }); },
      issue: async () => { const d = await some(['invoices', 'bills'], x => x.status === 'draft'); if (d) await save(d, 'issue', { status: d.table === 'invoices' ? 'sent' : 'approved' }); },
      void: async () => { const d = await some(undefined, x => x.status !== 'void'); if (d) await save(d, `void (${d.date})`, { status: 'void' }); },
      remove: async () => { const d = await some(undefined, () => true); if (d) await step(`delete ${d.number} (${d.date})`, 'document.post', { action: 'delete', collection: d.table, docId: d.id, data: {} }); },
      pay: async () => {
        const d = await some(['invoices', 'bills'], x => due(x) > 0);
        if (!d) return;
        const selling = d.table === 'invoices', amountCents = next() < 0.5 ? due(d) : upTo(due(d));
        await step(`pay ${d.number} ${amountCents}`, 'payment.receive', { ...(selling ? { customerId: customer.id } : { vendorId: vendor.id }), amountCents, paymentDate: date(), paymentMethod: 'bank_transfer', cashAccountId: cash, allocations: [{ documentId: d.id, documentType: selling ? 'invoice' : 'bill', amountCents }] });
      },
      unpay: async () => { const p = pick((await c.rows('payments')).filter(x => x.status !== 'void')); if (p) await step(`void payment ${p.number}`, 'payment.void', { paymentId: p.id, date: date() }); },
      settle: async () => {
        const d = await some(['creditNotes', 'vendorCredits'], x => x.remainingCents > 0 && x.status !== 'void'), kind = d?.table === 'creditNotes' ? 'customer' : 'vendor';
        if (d) await step(`pay back ${d.number}`, 'payment.creditrefund', { kind, creditId: d.id, amountCents: next() < 0.5 ? d.remainingCents : upTo(d.remainingCents), cashAccountId: cash, date: date() });
      },
      useCredits: () => { const kind = pick(['customer', 'vendor']); return step(`use the credits of the ${kind}`, 'payment.creditsautoapply', { kind }); },
      writeOff: async () => { const d = await some(['invoices'], x => due(x) > 0); if (d) await step(`write off ${d.number}`, 'invoice.writeoff', { invoiceId: d.id, date: date(), badDebtAccountId: c.account('5200') }); },
      undoWriteOff: async () => { const d = await some(['invoices'], x => x.writtenOffCents > 0); if (d) await step(`undo the write-off of ${d.number}`, 'invoice.writeoffreverse', { invoiceId: d.id, date: date() }); },
      rename: async () => { const name = pick(['Wharf', 'Quay', 'Harbour']); if (await step(`Wharf is now ${name}`, 'workspace.dimensionnode', { dimensionId: 'location', nodeId: 'Wharf', fields: { description: name } })) { wharf = name; names.add(name); } },
      file: async () => {
        const month = pick(MONTHS), input = { startDate: `${month}-01`, endDate: last(month) };
        const now = await returned(input.startDate, input.endDate), done = await step(`file ${month}`, 'tax.file', input);
        assert.equal(done, !filed.has(month), `a month is filed once\n${story()}`);
        if (done) filed.set(month, { boxes: now.boxes });
      },
      close: async () => { const month = MONTHS.find(m => !closed.has(m)); if (month && last(month) < date() && await step(`close ${month}`, 'period.close', { mode: 'hard', month })) closed.add(month); },
    };
    const returned = async (startDate: string, endDate: string) => (await c.get(`/api/v1/workspaces/${c.id}/tax-returns/preview`, { startDate, endDate })).return as Row;
    const box = (r: Row, key: string) => (r.boxes as Row[]).find(b => b.key === key)!.cents as number;
    const agree = async () => {
      const entries = (await c.rows('transactions')).filter(t => t.status !== 'void');
      const taken = (from: string, to: string, branches?: string[]) => 0 - entries.filter(t => t.date >= from && t.date <= to).flatMap(t => t.lines as Row[]).filter(l => l.accountId === taxAccount.id && (!branches || branches.includes(names.has(l.dimensions?.location) ? 'Wharf' : l.dimensions?.location ?? 'Lane'))).reduce((sum, l) => sum + (l.baseAmountCents ?? l.amountCents), 0);
      const months = await Promise.all(MONTHS.map(async m => ({ m, r: await returned(`${m}-01`, last(m)) })));
      assert.deepEqual(months.map(({ m, r }) => [m, box(r, '5')]), MONTHS.map(m => [m, taken(`${m}-01`, last(m))]), `the return is the books' tax account\n${story()}`);
      for (const { r } of months) assert.equal(box(r, '1') - box(r, '4'), box(r, '5'), story());
      assert.equal(box(await returned('2026-03-01', '2026-06-30'), '5'), months.reduce((sum, { r }) => sum + box(r, '5'), 0), `the months are the whole\n${story()}`);
      const [invoices, bills, creditNotes, vendorCredits, workspace] = [...await Promise.all((['invoices', 'bills', 'creditNotes', 'vendorCredits']).map(c.rows)), (await app.db.collection('workspaces').doc(c.id).get()).data()] as unknown as [TaxableDocument[], TaxableDocument[], TaxableDocument[], TaxableDocument[], Row];
      for (const { m, r } of months) {
        const period = { startDate: `${m}-01`, endDate: last(m) };
        const rates = taxByRate({ invoices, bills, creditNotes, vendorCredits, ...period, baseCurrency: books, claimable: doc => purchaseTaxClaimable(workspace, doc) });
        assert.deepEqual([rates.reduce((sum, x) => sum + x.salesTaxCents, 0), rates.reduce((sum, x) => sum + x.purchasesTaxCents - (x.purchasesTaxInCostCents || 0), 0)], [box(r, '1'), box(r, '4')], `the taxes by rate are the return of ${m}\n${story()}`);
        if (!us) {
          const own = Object.entries(NUMBERS).map(([registration, branches]) => {
            const { boxes } = israelVatReturnWithBoxes({ registration, profiles: workspace.taxProfiles, order: ['location'], invoices, bills, creditNotes, vendorCredits, ...period, baseCurrency: books } as never);
            return { boxes, branches, due: box({ boxes }, '5') };
          });
          assert.equal(own.reduce((sum, x) => sum + x.due, 0), box(r, '5'), `the returns of the two numbers are the whole of ${m}\n${story()}`);
          if (!mixing) assert.deepEqual(own.map(x => x.due), own.map(x => taken(period.startDate, period.endDate, x.branches)), `each number's return is its branches' tax account in ${m}\n${story()}`);
          continue;
        }
        const { usSales } = prepareUsSalesTaxReturn('sales_tax:US-OH:1', { profiles, order: ['world'], usInvoices: invoices as never, usCreditNotes: creditNotes as never, customers: [customer] as never, ...period }, books);
        assert.deepEqual([usSales!.taxCollectedCents, usSales!.byJurisdiction.reduce((sum, x) => sum + x.taxCents, usSales!.unsplitTaxCents), usSales!.grossSalesCents], [box(r, '1'), box(r, '1'), usSales!.taxableSalesCents + usSales!.exemptSalesCents], `the state's return of ${m}\n${story()}`);
      }
      for (const saved of await c.rows('taxReturns')) assert.deepEqual(saved.boxes, filed.get(saved.startDate.slice(0, 7))!.boxes, `a filed return stays\n${story()}`);
    };
    const often = ['invoice', 'invoice', 'invoice', 'bill', 'bill', 'creditNote', 'vendorCredit', 'correct', 'correct', 'redate', 'redate', 'rate', 'issue', 'void', 'void', 'remove', 'pay', 'pay', 'unpay', 'settle', 'useCredits', 'writeOff', 'undoWriteOff', 'file', 'close', 'rename'];
    for (let i = 0; i < 45; i++) { await moves[pick(often)](); day += upTo(4); await agree(); }
    const { tb } = await c.booksAgree('2026-01-01', '2026-12-31', 'location', BRANCHES, { ownBalance: true });
    assert.ok(tb);
    // the tax of each branch, and of what names none, is what its lines on the tax account add up to
    const [from, to] = ['2026-03-01', '2026-06-30'], summary = async (labels?: string) => (await c.report('registry/tax-summary', { startDate: from, endDate: to, ...(labels ? { labels } : {}) })).metadata.netTaxLiabilityCents as number;
    const onAccount = async (name: string) => 0 - (await c.rows('transactions')).filter(t => t.status !== 'void' && t.date >= from && t.date <= to).flatMap(t => t.lines as Row[])
      .filter(l => l.accountId === taxAccount.id && (names.has(l.dimensions?.location) ? 'Wharf' : l.dimensions?.location) === name).reduce((sum, l) => sum + (l.baseAmountCents ?? l.amountCents), 0);
    const each = await Promise.all([...BRANCHES, 'Unassigned'].map(name => summary(`location=${name}`)));
    assert.equal(each.reduce((sum, cents) => sum + cents, 0), await summary(), `the branches are the whole\n${story()}`);
    assert.deepEqual(each.slice(0, 3), await Promise.all(BRANCHES.map(onAccount)), `the tax of a branch is its tax account\n${story()}`);
    // books that had such profiles before the family was kept get the same one from the database update
    const kept = async () => (await app.db.collection('workspaces').doc(c.id).get()).data()!.taxProfiles.family;
    const family = await kept();
    assert.equal(family?.['location:dock'], us ? undefined : 'Wharf');
    await app.db.pool.query("update public.workspaces set data = data #- '{taxProfiles,family}' where id = $1", [c.id]);
    await app.db.pool.query(readFileSync('supabase/migrations/20261226020000_label_families.sql', 'utf8'));
    assert.deepEqual(await kept(), family, story());
    if (process.env.LF_PLAY_STORY) console.log(story());
  });
});

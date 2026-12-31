/**
 * Fixed assets played in a random order against the real program: bought by an entry or by a bill, with a branch or
 * without, depreciated month by month, moved to the other branch or to other accounts, added to, sold or scrapped whole
 * or in part, and every one of these undone, in euro, yen and dinar books; in half of the plays every line must name its
 * branch. Nothing here knows how the entries are made. It knows what must hold whatever the order was:
 *   after every step  every entry balances, as a whole and for each branch; the asset accounts hold, per account and
 *                     branch, what the assets kept there cost, and accumulated depreciation what they lost; the expense
 *                     and the gain or loss are at the branch the asset was at; what was undone left nothing behind
 *   on any day        the register of that day is, per account and branch, what the books of that day say, and so is the
 *                     depreciation ledger at the start, during and at the end of a period
 *   at the end        the reports agree with each other for the company and for each branch; with everything sold the
 *                     asset accounts are empty
 * A failure prints the seed and the steps: LF_PLAY_SEED=7 runs only that one (7,8,9 those three), LF_PLAY_STEPS=50 makes
 * them longer, LF_PLAY_STORY=1 prints the steps of a play that passes too.
 */
import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { assetRegisterAsOf, depreciationLedgerOver } from '../areas/assets/server/assetRegisterService';
import { startCompanies, type Companies, type Row } from './helpers/companyJourney';
import { dice } from './helpers/dice';

const BRANCHES = ['Quarry Road', 'Tern Quay'];
const SEEDS = process.env.LF_PLAY_SEED ? process.env.LF_PLAY_SEED.split(',').map(Number) : [1, 2, 3, 4, 5, 6];
const STEPS = Number(process.env.LF_PLAY_STEPS) || 30;
const BOOKS = [{ books: 'EUR', price: 400_000 }, { books: 'JPY', price: 90_000 }, { books: 'KWD', price: 700_000 }];
const sum = (list: number[]) => list.reduce((a, b) => a + b, 0);
type Held = Record<string, number>;
const put = (held: Held, key: string, cents: number) => { held[key] = (held[key] || 0) + cents; if (!held[key]) delete held[key]; };

describe('assets in a random order say the same everywhere', { skip: !process.env.LF_TEST_DATABASE_URL && 'LF_TEST_DATABASE_URL not set' }, () => {
  let app: Companies;
  beforeEach(async () => { app = await startCompanies('asset-play'); });
  afterEach(async () => { await app?.stop(); });

  for (const seed of SEEDS) test(`play ${seed}`, { timeout: 240_000 }, async () => {
    const { next, upTo, pick } = dice(seed);
    const { books, price } = BOOKS[(seed - 1) % BOOKS.length];
    const everyLineLabelled = seed % 2 === 0;
    const c = await app.company({ name: `Tern & Quarry ${seed}`, kinds: ['hospitality'], currency: books, timezone: 'UTC', labels: { location: { values: BRANCHES, ownBalance: true } } });
    await c.importRows('accounts', [
      ['1610', 'Vans', 'asset'], ['1620', 'Kitchen', 'asset'], ['1690', 'Accumulated Depreciation', 'asset'], ['1695', 'Accumulated Depreciation, kitchen', 'asset'],
      ['1980', 'Between branches', 'asset'], ['6820', 'Depreciation Expense', 'expense'], ['6830', 'Gain or loss on assets sold', 'expense'],
    ].map(([code, name, type]) => ({ code, name, type })));
    await c.importRows('vendors', [{ name: 'Oakmoor Motors' }]);
    await c.readChart();
    if (everyLineLabelled) {
      const workspace = (await app.db.collection('workspaces').doc(c.id).get()).data() as Row;
      await c.run('workspace.dimensionaxes', { dimensions: workspace.dimensions.map((d: Row) => (d.id === 'location' ? { ...d, enforceOnPost: true } : d)) });
    }
    const code = new Map(['1610', '1620', '1690', '1695', '6820', '6830'].map(x => [c.account(x), x]));

    const steps: string[] = [];
    const story = () => `seed ${seed} (${books}${everyLineLabelled ? ', every line names its branch' : ''}):\n  ${steps.join('\n  ')}`;
    let month = 1, day = 1, number = 0; // January 2025
    const monthOf = (n: number) => `${2025 + Math.floor((n - 1) / 12)}-${String(1 + (n - 1) % 12).padStart(2, '0')}`;
    const today = () => `${monthOf(month)}-${String(day).padStart(2, '0')}`;
    const step = async (what: string, name: string, input: Row): Promise<Row | null> => {
      const answer = await c.refused(name, input);
      steps.push(`${today()} ${what}: ${answer.status < 300 ? 'done' : `${answer.status} ${String(answer.body?.message ?? '')}`}`);
      assert.ok(answer.status < 500 && answer.status !== 429, `a step failed (${answer.status})\n${story()}`);
      return answer.status < 300 ? (answer.body.data ?? answer.body) as Row : null;
    };

    const branchOfLine = (l: Row) => String(l.dimensions?.location ?? 'none');
    /** the branch its bill line named, for an asset that does not say it itself yet */
    const billed = new Map<string, string>();
    const branchOf = (a: Row) => String(a.dimensions?.location ?? (a.dimensions ? 'none' : billed.get(a.id) ?? 'none'));
    const assets = async () => (await c.rows('assets')).sort((a, b) => String(a.name).localeCompare(String(b.name)));
    const assetRow = async (id: string) => (await assets()).find(a => a.id === id) as Row;
    const expense: Held = {}, gain: Held = {};
    const checked = new Set<string>();
    const booksOn = (entries: Row[], date: string, codes: string[]): Held => {
      const held: Held = {};
      for (const t of entries) if (t.status !== 'void' && String(t.date).slice(0, 10) <= date) for (const l of t.lines as Row[]) {
        const at = code.get(l.accountId);
        if (at && codes.includes(at)) put(held, `${at} ${branchOfLine(l)}`, l.amountCents);
      }
      return held;
    };

    /** What must hold after every step. */
    const holds = async () => {
      const [entries, list] = await Promise.all([c.rows('transactions'), assets()]);
      for (const entry of entries) {
        if (checked.has(entry.id)) continue;
        checked.add(entry.id);
        for (const branch of [...BRANCHES, 'none']) assert.equal(sum((entry.lines as Row[]).filter(l => branchOfLine(l) === branch).map(l => l.amountCents)), 0, `"${entry.description}" balances for ${branch}: ${JSON.stringify(entry.lines)}\n${story()}`);
      }
      const kept: Held = {};
      for (const a of list.filter(x => x.status !== 'disposed')) {
        put(kept, `${code.get(a.assetAccountId)} ${branchOf(a)}`, a.purchasePriceCents);
        put(kept, `${code.get(a.accumulatedAccountId)} ${branchOf(a)}`, -(a.accumulatedDepreciationCents || 0));
        assert.ok((a.accumulatedDepreciationCents || 0) <= a.purchasePriceCents - a.salvageValueCents, `${a.name} never loses more than it can\n${story()}`);
      }
      assert.deepEqual(byKey(booksOn(entries, '9999-12-31', ['1610', '1620', '1690', '1695'])), byKey(kept), `the asset accounts are the assets\n${story()}`);
      assert.deepEqual(bare(booksOn(entries, '9999-12-31', ['6820'])), expense, `the depreciation of each branch\n${story()}`);
      assert.deepEqual(bare(booksOn(entries, '9999-12-31', ['6830'])), Object.fromEntries(Object.entries(gain).map(([k, v]) => [k, -v])), `the gain or loss of each branch\n${story()}`);

      // on any day: the register, and the ledger of a period that ends then
      const on = `${monthOf(upTo(month))}-${String(upTo(28)).padStart(2, '0')}`, from = `${monthOf(upTo(month))}-01`;
      const register = await assetRegisterAsOf(app.db, c.id, on);
      const shown: Held = {};
      for (const r of register.rows) {
        const branch = String(r.dimensions?.location ?? (r.dimensions ? 'none' : billed.get(r.id) ?? 'none'));
        put(shown, `cost ${r.category} ${branch}`, r.costCents);
        put(shown, `lost ${branch}`, -r.depreciationCents);
      }
      const there: Held = {};
      for (const [key, cents] of Object.entries(booksOn(entries, on, ['1610', '1620', '1690', '1695']))) {
        const [account, branch] = [key.slice(0, 4), key.slice(5)];
        put(there, account < '1690' ? `cost ${account === '1610' ? 'Vans' : 'Kitchen'} ${branch}` : `lost ${branch}`, cents);
      }
      assert.deepEqual(byKey(shown), byKey(there), `the register of ${on} is what the books say\n${story()}`);
      if (from <= on) {
        const ledger = (await depreciationLedgerOver(app.db, c.id, from, on)).rows;
        const spent = (until: string) => sum(Object.values(booksOn(entries, until, ['6820'])));
        assert.equal(sum(ledger.map(r => r.periodCents)), spent(on) - spent(dayBefore(from)), `the ledger of ${from} to ${on} is the expense of those days\n${story()}`);
        for (const r of ledger) assert.equal(r.openingCents + r.periodCents - r.soldCents, r.closingCents);
      }
    };
    const bare = (held: Held): Held => Object.fromEntries(Object.entries(held).map(([k, v]) => [k.slice(5), v]));
    const byKey = (held: Held) => Object.entries(held).sort(([a], [b]) => a.localeCompare(b));
    const dayBefore = (date: string) => new Date(Date.parse(`${date}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);

    const buy = async () => {
      const labelled = everyLineLabelled || next() < 0.8;
      const branch = pick(BRANCHES), name = `Asset ${String(++number).padStart(2, '0')}`, id = `${c.id}_a${number}`;
      const [assetCode, lostCode] = next() < 0.5 ? ['1610', '1690'] : ['1620', '1695'];
      const cost = Math.round(price * (0.3 + next())), salvage = next() < 0.4 ? Math.round(cost * 0.1) : 0;
      const at = labelled ? { location: branch } : undefined;
      let source: Row = {};
      if (next() < 0.4) {
        const billId = await c.bill(`B-${number}`, 'Oakmoor Motors', today(), today(), [[assetCode, cost, at]]);
        source = { sourceBillId: billId, sourceBillLine: 0 };
        if (labelled) billed.set(id, branch);
      } else {
        await c.entry(today(), `Bought ${name}`, [[assetCode, cost, at], ['1010', -cost, at]]);
        if (at) source = { dimensions: at };
      }
      await step(`buy ${name} for ${cost} (${assetCode}, ${labelled ? branch : 'no branch'}${source.sourceBillId ? ', by a bill' : ''})`, 'record.save', { collection: 'assets', create: true, id, data: {
        name, purchaseDate: today(), purchasePriceCents: cost, salvageValueCents: salvage, usefulLifeYears: pick([1, 2, 3, 5]), depreciationMethod: pick(['straight-line', 'straight-line', 'declining-balance']),
        accumulatedDepreciationCents: 0, status: 'active', assetAccountId: c.account(assetCode), accumulatedAccountId: c.account(lostCode), expenseAccountId: c.account('6820'), ...source,
      } });
    };
    /** Straight-line, worked out here: the same amount each month from the month after it was bought, the last takes the rest. */
    const plain = (a: Row, through: number) => {
      const [y, m] = String(a.purchaseDate).split('-').map(Number), months = a.usefulLifeYears * 12;
      const passed = Math.min(months, Math.max(0, through - ((y - 2025) * 12 + m))), whole = a.purchasePriceCents - a.salvageValueCents;
      return passed === months ? whole : Math.min(whole, Math.round(whole / months) * passed);
    };
    const runs: Array<{ id: string; month: number }> = [];
    const depreciate = async (of: number) => {
      const before = new Map((await assets()).map(a => [a.id, a]));
      const result = await step(`depreciation of ${monthOf(of)}`, 'period.depreciation', { month: monthOf(of) });
      if (!result?.transactionId) return;
      runs.push({ id: result.transactionId, month: of });
      for (const a of await assets()) {
        put(expense, branchOf(a), (a.accumulatedDepreciationCents || 0) - (before.get(a.id)!.accumulatedDepreciationCents || 0));
        if (a.status === 'active' && a.depreciationMethod === 'straight-line' && !a.costAdditions?.length && !a.partialDisposals?.length) assert.equal(a.accumulatedDepreciationCents || 0, Math.max(before.get(a.id)!.accumulatedDepreciationCents || 0, plain(a, of)), `${a.name} after ${monthOf(of)}\n${story()}`);
      }
    };
    const undoRun = async () => {
      if (!runs.length) return;
      const run = pick(runs), before = await assets();
      const entry = (await c.rows('transactions')).find(t => t.id === run.id) as Row;
      const date = next() < 0.6 ? String(entry.date).slice(0, 10) : today();
      if (!await step(`reverse the depreciation of ${monthOf(run.month)} on ${date}`, 'journal.reverse', { id: run.id, reversalDate: date })) return;
      runs.splice(runs.indexOf(run), 1);
      for (const x of entry.metadata.assets as Row[]) {
        const was = before.find(a => a.id === x.assetId)!;
        put(expense, branchOf(was), -x.amountCents);
        assert.equal((await assetRow(x.assetId)).accumulatedDepreciationCents, was.accumulatedDepreciationCents - x.amountCents, `${was.name} gives the month back\n${story()}`);
      }
      if (next() < 0.7) await depreciate(run.month);
    };

    const sales: Array<{ id: string; branch: string; catchUp: number; gain: number; before: Row; workSince: number }> = [];
    const sell = async (a: Row) => {
      const part = next() < 0.5 ? upTo(99) : undefined, proceeds = next() < 0.3 ? 0 : Math.round(a.purchasePriceCents * (part ?? 100) / 100 * next());
      const result = await step(`${proceeds ? `sell for ${proceeds}` : 'scrap'} ${part ? `${part}% of ` : ''}${a.name}`, 'asset.dispose', { assetId: a.id, date: today(), proceedsCents: proceeds, proceedsAccountId: c.account('1010'), gainLossAccountId: c.account('6830'), ...(part ? { portionPercent: part } : {}) });
      if (!result) return;
      const after = await assetRow(a.id), lost = a.accumulatedDepreciationCents || 0;
      const costGone = part ? a.purchasePriceCents - after.purchasePriceCents : a.purchasePriceCents;
      const lostGone = part ? lost + result.catchUpCents - after.accumulatedDepreciationCents : after.accumulatedDepreciationCents;
      if (part) assert.ok(Math.abs(costGone - a.purchasePriceCents * part / 100) <= 1, `${part}% of the cost leaves\n${story()}`);
      const won = proceeds - (costGone - lostGone);
      assert.equal(result.gainLossCents, won, `the gain or loss of ${a.name}\n${story()}`);
      put(expense, branchOf(a), result.catchUpCents);
      put(gain, branchOf(a), won);
      sales.push({ id: a.id, branch: branchOf(a), catchUp: result.catchUpCents, gain: won, before: a, workSince: 0 });
    };
    const same = (a: Row, b: Row, keys: string[]) => assert.deepEqual(Object.fromEntries(keys.map(k => [k, a[k] ?? null])), Object.fromEntries(keys.map(k => [k, b[k] ?? null])), `${a.name} is as it was before\n${story()}`);
    const undoSale = async () => {
      if (!sales.length) return;
      const { id } = pick(sales);
      const name = (await assetRow(id)).name;
      if (!await step(`undo the sale of ${name}`, 'asset.undispose', { assetId: id })) return;
      const at = sales.findLastIndex(s => s.id === id), [sale] = sales.splice(at, 1);
      put(expense, sale.branch, -sale.catchUp);
      put(gain, sale.branch, -sale.gain);
      const now = await assetRow(id);
      same({ ...now, purchasePriceCents: now.purchasePriceCents - sale.workSince }, sale.before, ['purchasePriceCents', 'salvageValueCents', 'accumulatedDepreciationCents', 'depreciatedThrough', 'status', 'assetAccountId', 'accumulatedAccountId', 'disposedOn']);
    };
    const moves: Array<{ id: string; before: Row }> = [];
    const move = async (a: Row) => {
      const how = next(), other = BRANCHES.find(b => b !== branchOf(a))!;
      const toBranch = how < 0.7 ? { dimensions: { location: other }, betweenAccountId: c.account('1980') } : {};
      const toAccounts = how >= 0.5 ? (code.get(a.assetAccountId) === '1610' ? { assetAccountId: c.account('1620'), accumulatedAccountId: c.account('1695') } : { assetAccountId: c.account('1610'), accumulatedAccountId: c.account('1690') }) : {};
      if (await step(`move ${a.name}${how < 0.7 ? ` to ${other}` : ''}${how >= 0.5 ? ' to other accounts' : ''}`, 'asset.transfer', { assetId: a.id, date: today(), ...toBranch, ...toAccounts })) moves.push({ id: a.id, before: a });
    };
    const undoMove = async () => {
      if (!moves.length) return;
      const { id } = pick(moves);
      const now = await assetRow(id);
      if (!await step(`undo the move of ${now.name}`, 'asset.undotransfer', { assetId: id })) return;
      const [made] = moves.splice(moves.findLastIndex(m => m.id === id), 1);
      const after = await assetRow(id);
      same(after, made.before, ['assetAccountId', 'accumulatedAccountId']);
      assert.equal(branchOf(after), branchOf(made.before), `${after.name} is back\n${story()}`);
    };
    const addCost = async (a: Row) => {
      const cost = upTo(Math.round(price / 5)), branch = branchOf(a), at = branch === 'none' ? undefined : { location: branch };
      await c.entry(today(), `Work on ${a.name}`, [[code.get(a.assetAccountId)!, cost, at], ['1010', -cost, at]]);
      assert.ok(await step(`${cost} of work on ${a.name}`, 'asset.costaddition', { assetId: a.id, date: today(), amountCents: cost }), story());
      for (const sale of sales) if (sale.id === a.id) sale.workSince += cost; // undoing the sale leaves the work
    };

    await buy();
    for (let i = 0; i < STEPS && month < 23; i++) {
      const active = (await assets()).filter(a => a.status !== 'disposed'), r = next();
      if (r < 0.15 || !active.length) await buy();
      else if (r < 0.42) { await depreciate(month); month += next() < 0.8 ? 1 : 2; day = 0; } // sometimes a month is forgotten, and caught up later
      else if (r < 0.57) await move(pick(active));
      else if (r < 0.70) await sell(pick(active));
      else if (r < 0.78) await undoSale();
      else if (r < 0.86) await undoMove();
      else if (r < 0.93) await undoRun();
      else await addCost(pick(active));
      day = Math.min(28, day + 1);
      await holds();
    }
    if (month > 22) month = 22;
    const { sheets } = await c.booksAgree('2025-01-01', '2026-11-30', 'location', BRANCHES, { ownBalance: true });
    if (everyLineLabelled) assert.equal(sheets.notLabelled.totalAssets, 0, story());
    month = 23; day = 1;
    for (const a of (await assets()).filter(x => x.status !== 'disposed')) assert.ok(await step(`sell ${a.name} at the end`, 'asset.dispose', { assetId: a.id, date: today(), proceedsCents: 0, gainLossAccountId: c.account('6830') }), story());
    assert.deepEqual(booksOn(await c.rows('transactions'), '9999-12-31', ['1610', '1620', '1690', '1695']), {}, `nothing is left in the asset accounts\n${story()}`);
    if (process.env.LF_PLAY_STORY) console.log(story());
  });
});

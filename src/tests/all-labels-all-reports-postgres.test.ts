/**
 * Every label through every report, filter and search (owner, 24 Dec): Quayside Works (fictional) runs restaurants, building
 * jobs, a delivery fleet, houses to rent and an agency in one set of books, with fourteen labels, one of them its own
 * invention. The same books are kept in euros (2 decimals), yen (none) and dinars (3); the amounts are in each currency's
 * smallest unit, so the expected figures are the same numbers three times.
 *
 * `BOOKS` below is the whole answer key, worked out by hand: every line with what it carries once names are read as the
 * values they name, and every shared line already divided into its shares. An expected figure is only ever the sum of the
 * rows a person would tick; nothing the program works out goes into it. `HAND` holds figures added up on paper as well, so
 * a slip in the ticking shows too.
 *
 * The lines are written the ways real books are: by the value's code, its name, its other name, in small letters, in the
 * older fields a line used to have, shared between values, in another currency, on an old entry's heading, and not at all.
 */
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { LABEL_CHOICES } from '../lib/businessPresets';
import type { DimensionDefinition } from '../types';
import { callApi } from './helpers/liveApiServer';
import { startCompanies, type Companies, type Company, type Row } from './helpers/companyJourney';

type Labels = Record<string, string>;
/** what the books hold: account code, amount (debit positive), the labels it counts under */
type Part = [code: string, amount: number, labels?: Labels];
interface Entry { key: string; date: string; parts: Part[]; /** how it is written, when not simply by code */ written?: Row }

const [BANK, OWED_TO_US, WE_OWE, EQUITY, DIGGER] = ['1010', '1100', '2000', '3000', '1540'];
const [FOOD, CONTRACTS, FREIGHT, RENT, DRINKS] = ['4000', '4010', '4020', '4030', '4100'];
const [FOOD_COST, MATERIALS, FUEL, REPAIRS, SUBCONTRACT, INSURANCE] = ['5000', '5010', '5020', '5030', '5110', '5230'];
const INCOME = [FOOD, CONTRACTS, FREIGHT, RENT, DRINKS];
const COGS = [FOOD_COST, MATERIALS];
const EXPENSE = [FUEL, REPAIRS, SUBCONTRACT, INSURANCE];
const [YEAR, YEAR_END] = ['2026-01-01', '2026-12-31'];

/** a client whose name uses every sign the filter's own language uses */
const AWKWARD = 'Oak; Ash | Elm = 50%*!';
const VALUES: Array<{ id: string; dimensionId: string; description: string; parentId?: string; aliases?: string[] }> = [
  { id: 'NORTH', dimensionId: 'location', description: 'North' },
  { id: 'QUAY', dimensionId: 'location', description: 'Quay Street', parentId: 'NORTH' },
  { id: 'KIOSK', dimensionId: 'location', description: 'Quay kiosk', parentId: 'QUAY' },
  { id: 'MILL', dimensionId: 'location', description: 'Mill Lane', parentId: 'NORTH', aliases: ['The Mill'] },
  { id: 'SOUTH', dimensionId: 'location', description: 'South' },
  { id: 'HARB', dimensionId: 'location', description: 'Harbour', parentId: 'SOUTH' },
  { id: 'TOWER', dimensionId: 'project', description: 'Tower' },
  { id: 'ROOF', dimensionId: 'project', description: 'Tower roof', parentId: 'TOWER' },
  { id: 'BRIDGE', dimensionId: 'project', description: 'Bridge' },
  // the same code and name as a location, under another label
  { id: 'NORTH', dimensionId: 'region', description: 'North' },
  { id: AWKWARD, dimensionId: 'client', description: AWKWARD },
  { id: 'CAFE', dimensionId: 'client', description: 'Café Zoë' },
  { id: 'BEIT', dimensionId: 'client', description: 'בית קפה' },
  { id: 'V1', dimensionId: 'vehicle', description: 'Van one' },
  { id: 'V2', dimensionId: 'vehicle', description: 'Van two' },
  { id: 'FRONT', dimensionId: 'department', description: 'Front' },
  { id: 'BACK', dimensionId: 'department', description: 'Back' },
  { id: 'H1', dimensionId: 'property', description: 'House 1' },
  { id: 'DAY', dimensionId: 'crew', description: 'Day' },
  { id: 'NIGHT', dimensionId: 'crew', description: 'Night' },
];

const share = (weight: number, dimensions: Labels) => ({ weight, dimensions });
const both = (code: string, against: string, amount: number, labels?: Labels): Part[] => [[code, amount, labels], [against, -amount, labels]];

const BOOKS: Entry[] = [
  { key: 'owner', date: '2025-12-20', parts: both(BANK, EQUITY, 5_000_000) },
  { key: 'old-rent', date: '2025-12-22', parts: both(BANK, RENT, 120_000, { property: 'H1', location: 'QUAY' }) },
  { key: 'lunch', date: '2026-01-10', parts: [...both(BANK, FOOD, 60_000, { location: 'QUAY', crew: 'DAY' }), ...both(BANK, DRINKS, 30_000, { location: 'QUAY', crew: 'NIGHT' })] },
  { key: 'by-name', date: '2026-01-12', parts: both(BANK, FOOD, 12_345, { location: 'QUAY' }), written: { location: 'Quay Street' } },
  { key: 'by-alias', date: '2026-01-13', parts: both(INSURANCE, BANK, 4_321, { location: 'MILL', department: 'BACK' }), written: { location: 'the mill', department: 'back' } },
  { key: 'kiosk', date: '2026-01-14', parts: both(BANK, FOOD, 8_008, { location: 'KIOSK', crew: 'DAY' }) },
  // 10,001 shared a quarter and three quarters: 2,500.25 and 7,500.75, so 2,500 and 7,501
  { key: 'timber', date: '2026-02-02', parts: [...both(MATERIALS, BANK, 2_500, { project: 'TOWER', vehicle: 'V1' }), ...both(MATERIALS, BANK, 7_501, { project: 'ROOF', vehicle: 'V2' })],
    written: { split: [share(0.25, { project: 'TOWER', vehicle: 'V1' }), share(0.75, { project: 'Tower roof', vehicle: 'V2' })] } },
  // the line's own labels hold for what a share does not name
  { key: 'policy', date: '2026-02-03', parts: [...both(INSURANCE, BANK, 500, { location: 'MILL', crew: 'DAY', project: 'BRIDGE' }), ...both(INSURANCE, BANK, 500, { location: 'HARB', crew: 'DAY' })],
    written: { location: 'MILL', crew: 'DAY', split: [share(0.5, { project: 'BRIDGE' }), share(0.5, { location: 'HARB' })] } },
  { key: 'diesel', date: '2026-02-10', parts: [[FUEL, 8_000, { vehicle: 'V1', project: 'TOWER' }], [FUEL, 5_000, { vehicle: 'V2', project: 'BRIDGE' }], [WE_OWE, -13_000]] },
  { key: 'awkward', date: '2026-02-12', parts: both(BANK, CONTRACTS, 70_000, { client: AWKWARD, project: 'TOWER' }) },
  // the café's name typed with separate accents, as a Mac does
  { key: 'cafe', date: '2026-02-14', parts: both(OWED_TO_US, FREIGHT, 9_999, { client: 'CAFE', region: 'NORTH' }), written: { client: 'Café Zoë'.normalize('NFD'), region: 'north' } },
  { key: 'hebrew', date: '2026-02-15', parts: both(BANK, FREIGHT, 6_006, { client: 'BEIT' }), written: { client: 'בית קפה' } },
  // 1,000.01 dollars, 92,003 in the books' currency, a quarter and three quarters: 23,000.75 and 69,002.25, so 23,001 and 69,002
  { key: 'dollars', date: '2026-03-01', parts: [...both(REPAIRS, BANK, 23_001, { location: 'QUAY' }), ...both(REPAIRS, BANK, 69_002, { location: 'HARB' })],
    written: { currency: 'USD', amounts: [100_001, -100_001], home: [92_003, -92_003], split: [share(0.25, { location: 'QUAY' }), share(0.75, { location: 'HARB' })] } },
  { key: 'said-none', date: '2026-03-02', parts: both(INSURANCE, BANK, 777), written: { location: 'Unassigned' } },
  { key: 'region-only', date: '2026-03-03', parts: both(FUEL, BANK, 2_222, { region: 'NORTH' }) },
  { key: 'digger', date: '2026-03-05', parts: both(DIGGER, BANK, 250_000, { project: 'BRIDGE' }) },
  { key: 'older-fields', date: '2026-03-06', parts: both(SUBCONTRACT, BANK, 40_000, { location: 'MILL', project: 'TOWER' }), written: { older: { location: 'MILL', project: 'TOWER' } } },
  // the bank side says nothing; everything else on the entry is the harbour's
  { key: 'plain-bank', date: '2026-03-07', parts: [[FOOD, -7_000, { location: 'HARB' }], [BANK, 7_000]] },
  { key: 'wrong-sale', date: '2026-03-10', parts: both(BANK, FOOD, 5_555, { location: 'HARB', crew: 'NIGHT' }) },
  { key: 'wrong-sale-undone', date: '2026-03-11', parts: both(FOOD, BANK, 5_555, { location: 'HARB', crew: 'NIGHT' }) },
  // rows from before labels lived on the line: on the entry's heading, with one line saying otherwise
  { key: 'old-heading', date: '2026-03-20', parts: [[BANK, 11_000, { location: 'MILL', crew: 'NIGHT' }], [DRINKS, -11_000, { location: 'QUAY', crew: 'NIGHT' }]], written: { heading: { location: 'MILL', crew: 'NIGHT' }, own: [undefined, { location: 'QUAY' }] } },
];
/** never counted, whatever it carries */
const DRAFT: Part[] = both(BANK, FOOD, 99_999, { location: 'QUAY', crew: 'DAY' });

const within = (tree: string[]) => (value: string | undefined) => tree.includes(value ?? '');
const north = within(['NORTH', 'QUAY', 'KIOSK', 'MILL']);
const tower = within(['TOWER', 'ROOF']);
const written = AWKWARD.replace(/[;|=!*\\]/g, sign => `\\${sign}`);
/** A filter as it is written, and what a person ticking the rows would tick. */
const FILTERS: Array<[text: string, ticks: (l: Labels) => boolean]> = [
  ['location=QUAY', l => l.location === 'QUAY'],
  ['location=Quay Street', l => l.location === 'QUAY'],
  ['Location=the mill', l => l.location === 'MILL'],
  ['location=NORTH*', l => north(l.location)],
  ['location=QUAY*|SOUTH*', l => ['QUAY', 'KIOSK', 'SOUTH', 'HARB'].includes(l.location)],
  ['location=QUAY|HARB', l => l.location === 'QUAY' || l.location === 'HARB'],
  ['location!=QUAY', l => l.location !== 'QUAY'],
  ['location!=NORTH*', l => !north(l.location)],
  ['location=Unassigned', l => !l.location],
  ['location!=Unassigned', l => Boolean(l.location)],
  ['location=Unassigned|MILL', l => !l.location || l.location === 'MILL'],
  ['location=NORTH*;location!=QUAY', l => north(l.location) && l.location !== 'QUAY'],
  ['location=NORTH*;location!=QUAY;crew=DAY', l => north(l.location) && l.location !== 'QUAY' && l.crew === 'DAY'],
  ['crew shift=day;location=NORTH*', l => l.crew === 'DAY' && north(l.location)],
  ['crew=NIGHT', l => l.crew === 'NIGHT'],
  ['project=TOWER', l => l.project === 'TOWER'],
  ['project=TOWER*;vehicle=V1|V2', l => tower(l.project) && Boolean(l.vehicle)],
  ['project=TOWER*;vehicle!=V1', l => tower(l.project) && l.vehicle !== 'V1'],
  ['project!=Unassigned;location=Unassigned', l => Boolean(l.project) && !l.location],
  ['project=BRIDGE;crew=DAY', l => l.project === 'BRIDGE' && l.crew === 'DAY'],
  ['region=NORTH', l => l.region === 'NORTH'],
  ['location=NORTH', l => l.location === 'NORTH'],
  [`client=${written}`, l => l.client === AWKWARD],
  [`client!=${written}`, l => l.client !== AWKWARD],
  ['client=Café Zoë', l => l.client === 'CAFE'],
  ['client=בית קפה|CAFE', l => l.client === 'BEIT' || l.client === 'CAFE'],
  ['department=Back;location=MILL', l => l.department === 'BACK' && l.location === 'MILL'],
  ['property=H1', l => l.property === 'H1'],
  ['brand=Unassigned', () => true],
];

/** What is typed in the search box, and the entries it means. Two labels are asked of the same line; a value takes in what is beneath it. */
const SEARCHES: Array<[typed: string, keys: string]> = [
  // Quay Street and Quay kiosk
  ['location:quay', 'old-rent lunch by-name kiosk dollars old-heading'],
  ['location:"Quay Street"', 'old-rent lunch by-name kiosk dollars old-heading'],
  ['location:kiosk', 'kiosk'],
  ['location:mill', 'by-alias policy older-fields old-heading'],
  ['location:north', 'old-rent lunch by-name by-alias kiosk policy dollars older-fields old-heading'],
  ['location:north -location:quay', 'by-alias policy older-fields'],
  ['location:quay crew:night', 'lunch old-heading'],
  ['location:mill crew:day', 'policy'],
  // van one carries the tower's timber and van two the roof's: the tower takes in its roof, the roof does not take in the tower
  ['project:roof vehicle:v1', ''],
  ['project:roof vehicle:v2', 'timber'],
  ['project:tower vehicle:v1', 'timber diesel'],
  ['client:cafe', 'cafe'],
  ['client:"בית קפה"', 'hebrew'],
  ['region:north', 'cafe region-only'],
  ['department:back', 'by-alias'],
  ['property:"house 1"', 'old-rent'],
  ['"crew shift":day', ''],
  ['crew-shift:day', 'lunch kiosk policy'],
  ['project:bridge', 'policy diesel digger'],
  ['client:oak', 'awkward'],
];

const REFUSED: Array<[labels: string, code: string]> = [
  ['location=Nowhere', 'LABEL_UNKNOWN'],
  ['planet=Mars', 'LABEL_UNKNOWN'],
  ['location=', 'LABEL_SYNTAX'],
  ['location', 'LABEL_SYNTAX'],
  ['location=NORTH*|HARB', 'LABEL_SYNTAX'],
  ['location=Unassigned*', 'LABEL_UNSUPPORTED'],
];

interface Row2 { key: string; date: string; code: string; amount: number; labels: Labels }
const ROWS: Row2[] = BOOKS.flatMap(e => e.parts.map(([code, amount, labels = {}]) => ({ key: e.key, date: e.date, code, amount, labels })));
const inYear = (r: Row2) => r.date >= YEAR && r.date <= YEAR_END;
const add = (rows: Row2[], sign = 1) => rows.reduce((sum, r) => sum + sign * r.amount, 0);
const perAccount = (rows: Row2[], codes?: string[], sign = 1): Record<string, number> => {
  const out: Record<string, number> = {};
  for (const r of rows) if (!codes || codes.includes(r.code)) out[r.code] = (out[r.code] || 0) + sign * r.amount;
  return Object.fromEntries(Object.entries(out).filter(([, v]) => v !== 0).sort(([a], [b]) => a.localeCompare(b)));
};
const only = (rows: Row2[], codes: string[]) => rows.filter(r => codes.includes(r.code));
const profitOf = (rows: Row2[]) => {
  const [income, cogs, expense] = [add(only(rows, INCOME), -1), add(only(rows, COGS)), add(only(rows, EXPENSE))];
  return { income, cogs, expense, net: income - cogs - expense };
};

/** Added up on paper from the entries above, for 2026: income, cost of goods, other costs, result. */
const HAND: Record<string, [number, number, number, number]> = {
  // 60,000 + 30,000 + 12,345 + 11,000 = 113,345; repairs 23,001
  'location=QUAY': [113_345, 0, 23_001, 90_344],
  // + kiosk 8,008; insurance 4,321 + 500, subcontractor 40,000 at the mill
  'location=NORTH*': [121_353, 0, 67_822, 53_531],
  // 8,008 at the kiosk; 4,321 + 500 + 40,000 at the mill
  'location=NORTH*;location!=QUAY': [8_008, 0, 44_821, -36_813],
  // contract 70,000 + freight 9,999 + 6,006; timber 10,001; diesel 13,000 + 777 + 2,222
  'location=Unassigned': [86_005, 10_001, 15_999, 60_005],
  // timber 2,500 + 7,501, diesel 8,000
  'project=TOWER*;vehicle=V1|V2': [0, 10_001, 8_000, -18_001],
  'client=בית קפה|CAFE': [16_005, 0, 0, 16_005],
  // everything: 113,345 + 8,008 + 7,000 + 86,005 = 214,358; 10,001; 67,822 + 69,002 + 500 + 15,999 = 153,323
  'brand=Unassigned': [214_358, 10_001, 153_323, 51_034],
};

describe('every label through every report, filter and search', { skip: !process.env.LF_TEST_DATABASE_URL && 'LF_TEST_DATABASE_URL not set' }, () => {
  test('the answer key itself: every entry balances, and the figures added up on paper are the ticked ones', () => {
    for (const e of BOOKS) assert.equal(e.parts.reduce((sum, [, amount]) => sum + amount, 0), 0, `${e.key} balances`);
    for (const [text, [income, cogs, expense, net]] of Object.entries(HAND)) {
      const ticks = FILTERS.find(([t]) => t === text)![1];
      assert.deepEqual(profitOf(ROWS.filter(r => inYear(r) && ticks(r.labels))), { income, cogs, expense, net }, text);
    }
  });

  for (const currency of ['EUR', 'JPY', 'KWD']) {
    describe(`books in ${currency}`, () => {
      let app: Companies;
      let c: Company;
      const ids = new Map<string, string>();
      let codes = new Map<string, string>();
      /** the answer key, with what a test adds to the books */
      let rows = ROWS;
      const byCode = (map: Record<string, number>) => Object.fromEntries(Object.entries(map).filter(([, v]) => v !== 0).map(([id, v]) => [codes.get(id)!, v] as const).sort(([a], [b]) => a.localeCompare(b)));
      /** One question to the running server, each from a desk of its own: the server counts requests by address. */
      const ask = (path: string, params: Record<string, string>) => {
        desk++;
        const from = `10.${20 + ['EUR', 'JPY', 'KWD'].indexOf(currency)}.${desk >> 8}.${desk & 255}`;
        return callApi(app.base, 'GET', `/api/v1/${path}?${new URLSearchParams({ workspaceId: c.id, ...params })}`, { token: app.token, headers: { 'X-Forwarded-For': from } });
      };
      let desk = 0;
      /** Differences are gathered, so one run shows every report that is wrong and not only the first. */
      const compare = () => {
        const wrong: string[] = [];
        return {
          same: (what: string, got: unknown, want: unknown) => { const [a, b] = [got, want].map(v => JSON.parse(JSON.stringify(v))); try { assert.deepEqual(a, b); } catch { wrong.push(`${what}: got ${JSON.stringify(got)}, by hand ${JSON.stringify(want)}`); } },
          read: async (path: string, params: Record<string, string>) => {
            const answer = await ask(path, params);
            if (answer.status !== 200) wrong.push(`${path} ${JSON.stringify(params)}: ${answer.status} ${JSON.stringify(answer.json).slice(0, 300)}`);
            return answer.status === 200 ? answer.json as Row : null;
          },
          done: () => assert.deepEqual(wrong, []),
        };
      };
      const period = { startDate: YEAR, endDate: YEAR_END };

      after(async () => { await app?.stop(); });
      before(async () => {
        app = await startCompanies(`all-labels-${currency.toLowerCase()}`);
        c = await app.company({
          name: `Quayside Works ${currency}`, currency, timezone: 'Europe/Vienna', labels: {},
          kinds: ['hospitality', 'construction', 'logistics', 'realestate', 'software_agency', 'regional_distributor', 'manufacturing', 'multi_brand_ecommerce', 'nonprofit'],
          extraLabels: [...LABEL_CHOICES.filter(l => ['world', 'channel'].includes(l.id)), { id: 'crew', name: 'Crew shift' }] as DimensionDefinition[],
        });
        await c.run('workspace.dimensionnodes', { nodes: VALUES });
        codes = new Map((await c.rows('chartAccounts')).map(a => [a.id as string, String(a.code)]));
        for (const e of BOOKS) await write(e);
        await c.run('journal.create', { transaction: { workspaceId: c.id, date: '2026-03-12', description: 'draft', currency, status: 'draft', type: 'actual', lines: DRAFT.map(([code, amountCents, dimensions]) => ({ accountId: c.account(code), amountCents, dimensions })) } });
      });

      /** Saves an entry the way `written` says: one line per part, or one shared line per side. */
      async function write(e: Entry) {
        const how = e.written;
        if (e.key === 'wrong-sale-undone') {
          const done = await c.run('journal.reverse', { id: ids.get('wrong-sale')!, reversalDate: e.date });
          ids.set(e.key, done.reversal.id);
          return;
        }
        const { split, older, amounts, home, heading, own, currency: entryCurrency, ...renamed } = (how ?? {}) as Row;
        const labelled = (labels: Labels | undefined) => (Object.keys(renamed).length ? { dimensions: { ...labels, ...renamed } } : labels ? { dimensions: labels } : {});
        const sides = split ? [e.parts[0][0], e.parts[1][0]].map((code, i) => ({ code, amount: add(only(ROWS.filter(r => r.key === e.key), [code])), i })) : [];
        const lines = split
          ? sides.map(({ code, amount, i }) => ({ accountId: c.account(code), amountCents: amounts?.[i] ?? amount, ...(home ? { baseAmountCents: home[i] } : {}), ...labelled(undefined), splitAllocations: split }))
          : e.parts.map(([code, amountCents, labels], i) => ({ accountId: c.account(code), amountCents, ...(heading ? (own[i] ? { dimensions: own[i] } : {}) : older ?? labelled(labels)) }));
        const entry = { workspaceId: c.id, date: e.date, description: e.key, currency: entryCurrency ?? currency, status: 'completed', type: 'actual', lines };
        if (heading) {
          const id = `${c.id}_${e.key}`;
          await app.db.collection('transactions').doc(id).set({ ...entry, dimensions: heading });
          ids.set(e.key, id);
        } else ids.set(e.key, (await c.run('journal.create', { transaction: entry })).transaction.id);
      }

      const everyFilter = async () => {
        const { same, read: ask, done } = compare();
        await Promise.all(FILTERS.map(async ([labels, ticks]) => {
          const history = rows.filter(r => r.date <= YEAR_END && ticks(r.labels));
          const year = history.filter(inYear);
          const want = profitOf(year);
          const read = (path: string, params: Record<string, string>) => ask(`reports/${path}`, { ...params, labels });
          for (const path of ['profit-and-loss', 'pl']) {
            const pl = await read(path, period);
            if (!pl) continue;
            same(`${path} ${labels}`, [pl.income.total, pl.cogs.total, pl.expense.total, pl.netIncome], [want.income, want.cogs, want.expense, want.net]);
            for (const [section, list, sign] of [['income', INCOME, -1], ['cogs', COGS, 1], ['expense', EXPENSE, 1]] as const) {
              same(`${path} ${section} ${labels}`, byCode(Object.fromEntries(Object.entries(pl[section].accounts as Record<string, Row>).map(([id, a]) => [id, a.balance]))), perAccount(year, [...list], sign));
            }
          }
          const bs = await read('balance-sheet', { endDate: YEAR_END });
          if (bs) {
            same(`balance sheet assets ${labels}`, byCode(bs.assets), perAccount(history, [BANK, OWED_TO_US, DIGGER]));
            same(`balance sheet liabilities ${labels}`, byCode(bs.liabilities), perAccount(history, [WE_OWE], -1));
            same(`balance sheet equity and result ${labels}`, [bs.totalEquity, bs.netIncome], [add(only(history, [EQUITY]), -1), profitOf(history).net]);
          }
          const tb = await read('trial-balance', { asOfDate: YEAR_END });
          if (tb) same(`trial balance ${labels}`, c.byCode(tb.accounts, a => a.debit - a.credit), perAccount(history));
          const gl = await read('general-ledger', period);
          if (gl) for (const a of gl.accounts as Row[]) {
            const mine = only(history, [a.accountCode]);
            const now = mine.filter(inYear);
            // each account runs the way it usually stands: what is owed, put in or earned is counted up by a credit
            const way = Math.sign(a.type === 'asset' || a.type === 'expense' ? 1 : -1);
            same(`general ledger ${a.accountCode} ${labels}`, [a.openingBalanceCents, a.periodDebitsCents, a.periodCreditsCents, a.endingBalanceCents].map(Math.abs), [
              Math.abs(add(mine.filter(r => !inYear(r)))), add(now.filter(r => r.amount > 0)), -add(now.filter(r => r.amount < 0)), Math.abs(add(mine)),
            ]);
            same(`general ledger direction ${a.accountCode} ${labels}`, a.endingBalanceCents || 0, way * add(mine) || 0);
          }
          const all = await read('explain', { accountIds: [...codes.keys()].join(','), endDate: YEAR_END });
          if (all) same(`drill-down ${labels}`, perAccount((all.lines as Row[]).map(l => ({ key: '', date: l.date, code: codes.get(l.accountId)!, amount: l.amountCents, labels: {} }))), perAccount(history));
        }));
        done();
      };
      test('profit and loss, balance sheet, trial balance, general ledger and drill-down for every filter', { timeout: 120_000 }, everyFilter);

      test('the same filters in the report files: rows, totals and the spreadsheet text', { timeout: 120_000 }, async () => {
        const { same, read, done } = compare();
        await Promise.all(FILTERS.map(async ([labels, ticks]) => {
          const history = rows.filter(r => r.date <= YEAR_END && ticks(r.labels));
          const year = history.filter(inYear);
          const cells = (report: Row, pick: (cell: Row) => number) => Object.fromEntries((report.rows as Row[]).filter(r => String(r.id).startsWith('acc:')).map(r => [r.cells.code, pick(r.cells)] as const).filter(([, v]) => v !== 0).sort(([a], [b]) => a.localeCompare(b)));
          const pl = await read('reports/registry/profit-and-loss', { ...period, labels });
          if (pl) {
            same(`file: profit and loss ${labels}`, cells(pl, x => x.amountCents), { ...perAccount(year, INCOME, -1), ...perAccount(year, [...COGS, ...EXPENSE]) });
            same(`file: result ${labels}`, pl.totals.amountCents, profitOf(year).net);
          }
          const bs = await read('reports/registry/balance-sheet', { endDate: YEAR_END, labels });
          if (bs) same(`file: balance sheet ${labels}`, cells(bs, x => x.balanceCents), Object.fromEntries(Object.entries({ ...perAccount(history, [BANK, OWED_TO_US, DIGGER]), ...perAccount(history, [WE_OWE, EQUITY], -1) }).sort(([a], [b]) => a.localeCompare(b))));
          const tb = await read('reports/registry/trial-balance', { asOfDate: YEAR_END, labels });
          if (tb) same(`file: trial balance ${labels}`, cells(tb, x => x.debitCents - x.creditCents), perAccount(history));
          const gl = await read('reports/registry/general-ledger', { ...period, labels });
          if (gl) same(`file: general ledger ${labels}`, [gl.totals.debitCents, gl.totals.creditCents], [add(year.filter(r => r.amount > 0)), -add(year.filter(r => r.amount < 0))]);
          const csv = await ask('reports/registry/profit-and-loss', { ...period, labels, format: 'csv' });
          same(`file: the text names its filter ${labels}`, [csv.status, String(csv.json).includes('Label filter')], [200, true]);
        }));
        done();
      });

      const sideBySide = async () => {
        const { same, read, done } = compare();
        const axes = [...new Set([...VALUES.map(v => v.dimensionId), 'brand'])];
        const standing = await read('balances', { asOf: YEAR_END, byLabel: '1' });
        await Promise.all(axes.map(async axis => {
          const values = [...new Set(rows.map(r => r.labels[axis] ?? 'Unassigned'))];
          const by = await read('reports/by-label', { dimensionId: axis, ...period });
          if (by) {
            const want = Object.fromEntries(values.map(value => [value, profitOf(rows.filter(r => inYear(r) && (r.labels[axis] ?? 'Unassigned') === value))] as const)
              .filter(([value]) => rows.some(r => inYear(r) && ![BANK, OWED_TO_US, WE_OWE, EQUITY, DIGGER].includes(r.code) && (r.labels[axis] ?? 'Unassigned') === value))
              // a value whose sale was only made and taken back has nothing left to show
              .filter(([value]) => Object.keys(perAccount(rows.filter(r => inYear(r) && (r.labels[axis] ?? 'Unassigned') === value), [...INCOME, ...COGS, ...EXPENSE])).length > 0)
              .sort(([a], [b]) => a.localeCompare(b)));
            same(`profit by ${axis}`, Object.fromEntries((by.columns as Row[]).map(x => [x.value, { income: x.income, cogs: x.cogs, expense: x.expense, net: x.netIncome }] as const).sort(([a], [b]) => a.localeCompare(b))), want);
            const whole = profitOf(rows.filter(inYear));
            same(`profit by ${axis}: the whole`, [by.total.income, by.total.cogs, by.total.expense, by.total.netIncome], [whole.income, whole.cogs, whole.expense, whole.net]);
          }
          if (standing) {
            const mine: Row = standing.byLabel[axis] ?? { Unassigned: standing.accounts };
            same(`balances by ${axis}`, Object.fromEntries(Object.entries(mine).map(([value, accounts]) => [value, byCode(accounts as Record<string, number>)] as const).sort(([a], [b]) => a.localeCompare(b))),
              Object.fromEntries(values.map(value => [value, perAccount(rows.filter(r => (r.labels[axis] ?? 'Unassigned') === value))] as const).filter(([, sums]) => Object.keys(sums).length).sort(([a], [b]) => a.localeCompare(b))));
          }
          for (const value of values.filter(v => v !== 'Unassigned')) {
            const sheet = await read('reports/balance-sheet-by-label', { dimensionId: axis, value, endDate: YEAR_END });
            if (!sheet) continue;
            const mine = rows.filter(r => r.labels[axis] === value);
            same(`balance sheet of ${axis} ${value}`, [byCode(sheet.sheet.assets), byCode(sheet.sheet.liabilities), sheet.sheet.totalEquity, sheet.sheet.netIncome],
              [perAccount(mine, [BANK, OWED_TO_US, DIGGER]), perAccount(mine, [WE_OWE], -1), add(only(mine, [EQUITY]), -1), profitOf(mine).net]);
            const none = rows.filter(r => !r.labels[axis]);
            same(`balance sheet without ${axis}`, [byCode(sheet.notLabelled.sheet.assets), sheet.notLabelled.sheet.netIncome], [perAccount(none, [BANK, OWED_TO_US, DIGGER]), profitOf(none).net]);
          }
        }));
        done();
      };
      test('every label side by side: profit by label and balance sheet by label', { timeout: 120_000 }, sideBySide);

      test('cash flow for every filter, before and in the year', { timeout: 120_000 }, async () => {
        const { same, read, done } = compare();
        await Promise.all(FILTERS.map(async ([labels, ticks]) => {
          // whose cash it is: a bank line that names none of the filter's labels goes with the rest of its entry
          const asked = [...new Set(labels.split(';').map(x => x.split(/!?=/)[0].toLowerCase()).filter(x => /^[a-z ]+$/.test(x)).map(x => (x === 'crew shift' ? 'crew' : x)))];
          const cash = BOOKS.flatMap(e => {
            const mine = rows.filter(r => r.key === e.key);
            const says = (r: Row2) => asked.some(axis => r.labels[axis]);
            const spoken = mine.filter(says);
            return mine.filter(r => r.code === BANK && (says(r) || !spoken.length ? ticks(r.labels) : spoken.every(x => ticks(x.labels))));
          });
          // money in at the mill for drinks sold on the quay: neither is told what the other's money was for, so it is refused
          const [till, drinks] = rows.filter(r => r.key === 'old-heading').map(r => ticks(r.labels));
          if (till !== drinks && till) {
            for (const path of ['reports/cash-flow', 'reports/registry/cash-flow-statement']) {
              const refused = await ask(path, { ...period, labels });
              same(`cash flow ${labels} says which entry it cannot place`, [refused.status, (refused.json as Row).code, JSON.stringify(refused.json).includes('old-heading')], [400, 'LABEL_UNSUPPORTED', true]);
            }
            return;
          }
          const flow = await read('reports/cash-flow', { ...period, labels });
          const [before, year] = [add(cash.filter(r => !inYear(r))), cash.filter(inYear)];
          if (flow) same(`cash flow ${labels}`, [flow.openingCashCents, flow.netChange, flow.closingCashCents, flow.investing.total], [before, add(year), before + add(year), add(year.filter(r => r.key === 'digger'))]);
          const file = await read('reports/registry/cash-flow-statement', { ...period, labels });
          if (file) same(`file: cash flow ${labels}`, file.totals.netCents, add(year));
        }));
        done();
      });

      test('the search finds the entries a person would point at', { timeout: 120_000 }, async () => {
        const { same, read, done } = compare();
        const names = new Map([...ids].map(([key, id]) => [id, key]));
        await Promise.all(SEARCHES.map(async ([q, wanted]) => {
          const found = await read('balances/entry-query', { from: '2025-01-01', to: YEAR_END, q });
          if (found) same(`search ${q}`, (found.entries as Row[]).map(e => names.get(e.id) ?? 'draft').filter(k => k !== 'draft').sort(), wanted.split(' ').filter(Boolean).sort());
        }));
        done();
      });

      test('what no report can answer is refused, with the reason, and never answered without the filter', { timeout: 60_000 }, async () => {
        const { same, done } = compare();
        const reports: Array<[string, Record<string, string>]> = [['reports/profit-and-loss', period], ['reports/balance-sheet', { endDate: YEAR_END }], ['reports/trial-balance', { asOfDate: YEAR_END }],
          ['reports/general-ledger', period], ['reports/cash-flow', period], ['reports/registry/profit-and-loss', period]];
        await Promise.all(REFUSED.flatMap(([labels, code]) => reports.map(async ([path, params]) => {
          const answer = await ask(path, { ...params, labels });
          same(`${path} ${labels || '(empty)'}`, [answer.status, (answer.json as Row).code], [400, code]);
        })));
        for (const [path, params] of reports) same(`${path} with an empty filter`, (await ask(path, { ...params, labels: '' })).status, 400);
        const cash = await ask('reports/balance-sheet', { endDate: YEAR_END, basis: 'cash', labels: 'location=QUAY' });
        same('balance sheet on cash basis by label', [cash.status, (cash.json as Row).code], [400, 'LABEL_UNSUPPORTED']);
        done();
      });

      test('budget against actual, by label: March repairs and insurance', { timeout: 60_000 }, async () => {
        const { same, read, done } = compare();
        await c.run('budget.save', { targetId: c.account(REPAIRS), amountCents: 100_000, period: 'monthly', startDate: '2026-01-01' });
        // repairs 92,003: the quay 23,001, the harbour 69,002, asked for by the harbour's name
        const by = await read('reports/budget-vs-actual/explain', { month: '2026-03', dimensionId: 'location', value: 'Harbour' });
        if (by) {
          same('repairs by location', (by.rows as Row[]).map(r => [r.actual, Object.fromEntries((r.dimensions as Row[]).map(d => [d.value, d.actualCents]))]), [[92_003, { QUAY: 23_001, HARB: 69_002 }]]);
          same('repairs at the harbour', [by.dimensionScope.value, by.dimensionScope.actualCents], ['HARB', 69_002]);
        }
        done();
      });

      test('with a closed month kept ready, every label reads the same', { timeout: 120_000 }, async () => {
        const { buildSnapshot } = await import('../server/services/balanceSnapshots');
        // between the entries that write a value by its name and those that write it by its code
        await buildSnapshot(app.db, c.id, '2026-01-31');
        const standing = await c.get('/api/v1/balances', { asOf: YEAR_END, byLabel: '1' });
        assert.equal(standing.snapshot?.asOf, '2026-01-31', 'the kept month is the one read');
        await sideBySide();
      });

      test('a value renamed: the same figures by its code, its new name and the old one', { timeout: 60_000 }, async () => {
        const { same, read, done } = compare();
        await c.run('workspace.dimensionnode', { dimensionId: 'location', nodeId: 'QUAY', fields: { description: 'Old Harbour Road', aliases: ['Quay Street'] } });
        for (const value of ['QUAY', 'Old Harbour Road', 'quay street']) {
          const pl = await read('reports/profit-and-loss', { ...period, labels: `location=${value}` });
          if (pl) same(value, [pl.income.total, pl.cogs.total, pl.expense.total, pl.netIncome], HAND['location=QUAY']);
        }
        await sideBySide();
        done();
      });

      test('changed, matched with the bank and taken back, a line keeps its labels in every report', { timeout: 120_000 }, async () => {
        const stored = async (key: string) => (await app.db.collection('transactions').doc(ids.get(key)!).get()).data() as Row;
        // the shared policy: its words changed, the whole entry saved again
        await c.run('journal.edit', { id: ids.get('policy')!, transaction: { ...await stored('policy'), id: ids.get('policy')!, description: 'policy, checked' } });
        // the timber: marked as seen on the bank statement
        await c.run('reconciliations.reconcile', { operations: [{ id: ids.get('timber')!, type: 'updateTransaction', data: { status: 'reconciled' } }] });
        await everyFilter();
        // taken back on the last day: the repairs in dollars, and the entry whose labels are on its heading
        for (const key of ['dollars', 'old-heading']) await c.run('journal.reverse', { id: ids.get(key)!, reversalDate: '2026-12-30' });
        rows = [...ROWS, ...ROWS.filter(r => ['dollars', 'old-heading'].includes(r.key)).map(r => ({ ...r, key: `${r.key} back`, date: '2026-12-30', amount: -r.amount }))];
        await everyFilter();
        await sideBySide();
      });
    });
  }

  /**
   * Two branches on one invoice and one bill, each paid in part, worked by hand in yen (North / South):
   *   invoice 60,000 / 40,000 on 10 April, 50,000 received on 20 April: 30,000 / 20,000
   *   bill 10,000 / 20,000 on 12 April, 15,000 paid on 2 May: 5,000 / 10,000
   *   counted when earned: 60,000 - 10,000 = 50,000 and 40,000 - 20,000 = 20,000
   *   counted when paid, April: 30,000 and 20,000; to the end of May: 25,000 and 10,000
   *   31 May: bank 25,000 / 10,000, owed to us 30,000 / 20,000, we owe 5,000 / 10,000: again 50,000 and 20,000
   *   the receipt then taken back on 10 May: bank -5,000 / -10,000, owed to us 60,000 / 40,000
   */
  test('an invoice and a bill of two branches, paid in part and one payment taken back', { timeout: 120_000 }, async () => {
    const app = await startCompanies('all-labels-documents');
    try {
      const c = await app.company({ name: 'Two Quays', kinds: ['multi_brand_ecommerce'], currency: 'JPY', timezone: 'Asia/Tokyo', labels: { location: { values: ['North', 'South'] } } });
      await c.importRows('customers', [{ name: 'Acme' }]);
      await c.importRows('vendors', [{ name: 'Claywork' }]);
      const [ar, ap] = [c.codeOf('Receivables'), c.codeOf('Payables')];
      const sale = await c.invoice('I-1', 'Acme', '2026-04-10', '2026-05-10', [['4000', 60_000, { location: 'North' }], ['4000', 40_000, { location: 'south' }]]);
      const cost = await c.bill('B-1', 'Claywork', '2026-04-12', '2026-05-12', [['5200', 10_000, { location: 'North' }], ['5200', 20_000, { location: 'South' }]]);
      const pay = async (documentId: string, documentType: string, amountCents: number, paymentDate: string, party: Row) => c.run('payment.receive', { ...party, amountCents, paymentDate, paymentMethod: 'bank_transfer', cashAccountId: c.account('1010'), allocations: [{ documentId, documentType, amountCents }] });
      const received = await pay(sale, 'invoice', 50_000, '2026-04-20', { customerId: await c.idOf('customers', 'Acme') });
      await pay(cost, 'bill', 15_000, '2026-05-02', { vendorId: await c.idOf('vendors', 'Claywork') });

      const both = async (work: (shop: string) => Promise<unknown>) => [await work('North'), await work('South')];
      const profit = (basis: string, endDate: string) => both(async shop => (await c.report('profit-and-loss', { startDate: '2026-04-01', endDate, basis, labels: `location=${shop}` })).netIncome);
      const holds = () => both(async shop => {
        const tb = await c.report('trial-balance', { asOfDate: '2026-05-31', labels: `location=${shop}` });
        const map = c.byCode(tb.accounts, a => a.debit - a.credit);
        return ['1010', ar, ap].map(code => map[code] || 0);
      });
      assert.deepEqual(await profit('accrual', '2026-05-31'), [50_000, 20_000]);
      assert.deepEqual(await profit('cash', '2026-04-30'), [30_000, 20_000]);
      assert.deepEqual(await profit('cash', '2026-05-31'), [25_000, 10_000]);
      assert.deepEqual(await holds(), [[25_000, 30_000, -5_000], [10_000, 20_000, -10_000]]);
      const by = await c.report('by-label', { dimensionId: 'location', startDate: '2026-04-01', endDate: '2026-05-31' });
      assert.deepEqual((by.columns as Row[]).map(x => [x.value, x.netIncome]).sort(), [['North', 50_000], ['South', 20_000]]);

      await c.run('payment.void', { paymentId: received.paymentId ?? received.payment?.id, date: '2026-05-10' });
      assert.deepEqual(await holds(), [[-5_000, 60_000, -5_000], [-10_000, 40_000, -10_000]]);
      assert.deepEqual(await profit('accrual', '2026-05-31'), [50_000, 20_000]);
      assert.deepEqual(await profit('cash', '2026-05-31'), [-5_000, -10_000]);
    } finally { await app.stop(); }
  });
});

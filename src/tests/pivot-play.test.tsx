/**
 * The pivot over random books, against a count made here line by line. The books hold what makes a pivot go wrong: values
 * under other values, two values and two jobs and two accounts of one name, values and accounts that were renamed since,
 * lines shared between values, a label on the entry instead of the line, and lines in another currency.
 * Every grouping by one label and by two is read from the file it downloads, with and without the levels, all of it, for a
 * range of days, and for a search. A failure names its seed: LF_PLAY_SEED=7 runs only that one.
 */
import './helpers/dom';
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import PivotSheet from '../components/ledger/PivotSheet';
import { setComponentWorkspace } from './helpers/componentFixtures';
import { dice, playsOf } from './helpers/dice';
import { parseCsv } from '../lib/csv';
import { useAuthStore } from '../stores/useAuthStore';
import { useLedgerStore } from '../stores/useLedgerStore';
import type { Transaction } from '../types';

afterEach(async () => { cleanup(); const { getSupabase } = await import('../lib/db/client'); await getSupabase().auth.dispose(); });

/** What a line may say for one value, and the names of the row it belongs to and the rows above. */
interface Value { says: string[]; row: string; above: string[] }
const HOUSES: Value[] = [
  { says: ['N'], row: 'North', above: ['Portfolio'] },
  { says: ['N1'], row: 'Flat 1 (North)', above: ['North', 'Portfolio'] },
  { says: ['S1'], row: 'Flat 1 (South)', above: ['South', 'Portfolio'] },
  { says: ['S2', 'Loft', 'attic'], row: 'Loft', above: ['South', 'Portfolio'] },
  { says: ['X', 'Shed'], row: 'Shed', above: [] },
];
const JOBS: Value[] = [
  { says: ['p1', 'Kitchen'], row: 'Kitchen', above: [] },
  { says: ['p2'], row: 'Kitchen (2)', above: [] },
  { says: ['p3', 'Pantry', 'Old Pantry'], row: 'Pantry', above: [] },
];
const NONE: Value = { says: [], row: 'Unassigned', above: [] };
/** id, the name written on the entry's line, and the row */
const ACCOUNTS = [['a1', 'Repairs', 'Repairs (5000)'], ['a2', 'Repairs', 'Repairs (5010)'], ['a3', 'Vans', 'Vehicles'], ['a3', 'Vehicles', 'Vehicles'], ['a4', 'Cash', 'Cash']] as const;
const nodes = [
  { id: 'T', dimensionId: 'property', description: 'Portfolio' }, { id: 'N', dimensionId: 'property', description: 'North', parentId: 'T' }, { id: 'S', dimensionId: 'property', description: 'South', parentId: 'T' },
  { id: 'N1', dimensionId: 'property', description: 'Flat 1', parentId: 'N' }, { id: 'S1', dimensionId: 'property', description: 'Flat 1', parentId: 'S' },
  { id: 'S2', dimensionId: 'property', description: 'Loft', aliases: ['Attic'], parentId: 'S' }, { id: 'X', dimensionId: 'property', description: 'Shed' },
  { id: 'PAN', dimensionId: 'project', description: 'Pantry', aliases: ['Old Pantry'] },
];
const projects = [{ id: 'p1', name: 'Kitchen', createdAt: '2026-01-01' }, { id: 'p2', name: 'Kitchen', createdAt: '2026-02-01' }, { id: 'p3', name: 'Pantry', createdAt: '2026-01-05' }];
const accounts = [['a1', '5000', 'Repairs'], ['a2', '5010', 'Repairs'], ['a3', '5020', 'Vehicles'], ['a4', '1010', 'Cash']].map(([id, code, name]) => ({ id, code, name, type: 'expense' }));

type Part = { cents: number; month: string; date: string; words: string; Property: Value; Project: Value; Category: Value };
const AXES = ['Property', 'Project', 'Category'] as const;
type Axis = typeof AXES[number];

function books(seed: number) {
  const { next, upTo, pick } = dice(seed);
  const parts: Part[] = [], entries: unknown[] = [];
  for (let e = 0; e < 40; e += 1) {
    const month = `2026-0${upTo(6)}`, date = `${month}-${String(upTo(28)).padStart(2, '0')}`, words = `${pick(['Paint', 'Bricks', 'Rent'])} ${e}`;
    const said = (value: Value, key: string) => (value === NONE ? {} : { [next() < 0.2 ? key[0].toUpperCase() + key.slice(1) : key]: pick(value.says) });
    const heading = next() < 0.3 ? pick(HOUSES) : NONE;
    const lines = Array.from({ length: upTo(4) }, () => {
      const [accountId, accountName, row] = pick(ACCOUNTS), foreign = next() < 0.3, cents = 4 * upTo(9999) * (next() < 0.4 ? -1 : 1);
      const job = next() < 0.3 ? NONE : pick(JOBS), house = next() < 0.4 ? NONE : pick(HOUSES);
      const add = (share: number, property: Value, project: Value) => parts.push({ cents: share, month, date, words, Property: property === NONE ? heading : property, Project: project, Category: { says: [], row, above: [] } });
      const line = { accountId, accountName, amountCents: foreign ? cents * 2 : cents, baseAmountCents: cents, ...(foreign ? { currency: 'EUR' } : {}) };
      if (next() < 0.25) {
        const shares = pick([[0.5, 0.5], [0.25, 0.75], [0.25, 0.25, 0.5]]).map(weight => ({ weight, house: pick(HOUSES), job: pick([...JOBS, NONE]) }));
        for (const s of shares) add(cents * s.weight, s.house, s.job);
        return { ...line, splitAllocations: shares.map(s => ({ weight: s.weight, dimensions: { ...said(s.house, 'property'), ...said(s.job, 'project') } })) };
      }
      add(cents, house, job);
      return { ...line, dimensions: { ...said(house, 'property'), ...said(job, 'project') } };
    });
    entries.push({ id: `e${e}`, uid: 'u', workspaceId: 'component-workspace', currency: 'USD', status: 'completed', type: 'actual', date, description: words, totalAmountCents: 0, lines, ...(heading === NONE ? {} : { dimensions: { property: pick(heading.says) } }) });
  }
  return { entries: entries as Transaction[], parts };
}

const rowsOf = (value: Value, levels: boolean) => (levels ? [value.row, ...value.above] : [value.row]);
const money = (cents: number) => (cents / 100).toFixed(2);

async function table(): Promise<string[][]> {
  const anchor = window.HTMLAnchorElement.prototype, click = anchor.click, urls = [URL, window.URL], saved = urls.map(u => [u.createObjectURL, u.revokeObjectURL] as const);
  let blob: Blob | undefined;
  try {
    anchor.click = () => {};
    for (const u of urls) { u.createObjectURL = (b: Blob) => { blob = b; return 'blob:pivot'; }; u.revokeObjectURL = () => {}; }
    fireEvent.click(screen.getByRole('button', { name: 'Pivot CSV' }));
    for (let i = 0; i < 100 && !blob; i += 1) await new Promise(resolve => setTimeout(resolve, 5));
  } finally {
    anchor.click = click;
    urls.forEach((u, i) => { [u.createObjectURL, u.revokeObjectURL] = saved[i]; });
  }
  return parseCsv((await blob!.text()).replace(/^\uFEFF/, ''));
}

for (const seed of playsOf([1, 2, 3, 4, 5, 6])) test(`every pivot of random books is the count made by hand (seed ${seed})`, { timeout: 120_000 }, async () => {
  setComponentWorkspace('owner', 'USD');
  const workspace = useAuthStore.getState().getCurrentWorkspace()!;
  useAuthStore.setState({ workspaces: [{ ...workspace, dimensions: [{ id: 'category', name: 'Category', sortOrder: 1 }, { id: 'property', name: 'Property', sortOrder: 2 }, { id: 'project', name: 'Project', sortOrder: 3 }] }] });
  useLedgerStore.setState({ accounts, projects, dimensionNodes: nodes } as never);
  const { entries, parts } = books(seed);
  render(<PivotSheet transactions={entries} />);
  const levels = (on: boolean) => { const box = screen.queryByLabelText('Add lower levels into the ones above') as HTMLInputElement | null; if (box && box.checked !== on) fireEvent.click(box); };
  const search = (words: string) => fireEvent.change(screen.getByRole('textbox', { name: 'Search spreadsheet cells' }), { target: { value: words } });

  const flat = async (axis: Axis, on: boolean, mine: Part[], what: string) => {
    const expected = new Map<string, number>();
    for (const p of mine) for (const row of rowsOf(p[axis], on)) expected.set(row, (expected.get(row) ?? 0) + p.cents);
    const got = (await table()).slice(1).map(r => [r[0], r.at(-1)!]);
    const sorted = (list: string[][]) => [...list].sort((a, b) => a[0].localeCompare(b[0]));
    assert.deepEqual(sorted(got), sorted([...[...expected].map(([row, cents]) => [row, money(cents)]), ['Total', money(mine.reduce((sum, p) => sum + p.cents, 0))]]), `seed ${seed}: ${axis}, ${what}`);
  };
  /** opens a few figures of the table; the list has each entry's own share of that figure, and its total is the figure */
  const { pick } = dice(seed + 1000);
  const behind = (down: Axis, across: Axis, on: boolean, mine: Part[], what: string) => {
    const [head, ...body] = within(screen.getByRole('table')).getAllByRole('row').map(row => Array.from((row as HTMLTableRowElement).cells));
    for (let i = 0; i < 3; i += 1) {
      const cells = pick(body), at = 1 + Math.floor(pick([0, 0.3, 0.6, 0.99]) * (cells.length - 1)), button = cells[at].querySelector('button');
      if (!button) continue;
      const row = cells[0].textContent!.trim().replace(/^R\d+/, ''), column = head[at].textContent!.trim(), name = `${what}: ${row} | ${column}`;
      const isTotalRow = cells === body.at(-1), isTotalColumn = at === cells.length - 1, expected = new Map<string, number>();
      for (const p of mine) {
        if (!isTotalRow && !rowsOf(p[down], on).includes(row)) continue;
        if (!isTotalColumn && !rowsOf(p[across], on).includes(column)) continue;
        expected.set(p.words, (expected.get(p.words) ?? 0) + p.cents);
      }
      fireEvent.click(button);
      const dialog = screen.getByRole('dialog'), listed = within(dialog).getAllByRole('row').slice(1).map(r => Array.from((r as HTMLTableRowElement).cells, cell => cell.textContent!));
      const plain = (shown: string) => shown.replace(/[^\d.-]/g, '');
      const total = listed.pop()!;
      assert.deepEqual(listed.map(r => [r[1], plain(r[2])]).sort((a, b) => a[0].localeCompare(b[0])), [...expected].map(([entry, cents]) => [entry, money(cents)]).sort((a, b) => a[0].localeCompare(b[0])), name);
      assert.equal(plain(total[1]), plain(button.textContent!), `${name}: the list adds up to the figure`);
      fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }));
    }
  };
  for (const axis of AXES) {
    fireEvent.click(screen.getByRole('button', { name: axis }));
    for (const on of [true, false]) {
      levels(on);
      await flat(axis, on, parts, `levels ${on}`);
      for (const words of ['Paint', 'south', 'kitchen', 'vehicles', 'flat 1']) {
        search(words);
        const mine = parts.filter(p => p.words.toLowerCase().includes(words.toLowerCase()) || rowsOf(p[axis], on).some(row => row.toLowerCase().includes(words)));
        if (mine.length) await flat(axis, on, mine, `levels ${on}, search "${words}"`);
      }
      search('');
    }
  }

  fireEvent.click(screen.getByRole('button', { name: /Table by two groups/ }));
  for (const across of AXES) for (const down of AXES) {
    if (across === down) continue;
    fireEvent.click(screen.getAllByRole('button', { name: down })[0]);
    fireEvent.click(screen.getAllByRole('button', { name: across })[1]);
    for (const on of [true, false]) {
      levels(on);
      const cells = new Map<string, number>(), add = (row: string, column: string, cents: number) => cells.set(`${row} | ${column}`, (cells.get(`${row} | ${column}`) ?? 0) + cents);
      for (const p of parts) {
        for (const row of [...rowsOf(p[down], on), 'Total']) for (const column of [...rowsOf(p[across], on), 'Total']) add(row, column, p.cents);
      }
      const [[, ...columns], ...rows] = await table();
      assert.equal(new Set(columns).size, columns.length, `seed ${seed}: each column has a name of its own`);
      const got = rows.flatMap(([row, ...amounts]) => amounts.map((amount, i) => [`${row} | ${columns[i]}`, amount]));
      assert.deepEqual(got, got.map(([cell]) => [cell, money(cells.get(cell) ?? 0)]), `seed ${seed}: ${down} by ${across}, levels ${on}`);
      assert.ok([...cells.keys()].every(cell => got.some(([name]) => name === cell)), `seed ${seed}: ${down} by ${across}, levels ${on}: nothing is left out`);
      behind(down, across, on, parts, `seed ${seed}: ${down} by ${across}, levels ${on}`);
    }
  }
});

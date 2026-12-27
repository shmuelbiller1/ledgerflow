/**
 * The filters of the entries' list, over random books and against a count made here: by account, project, class and
 * location, on any line of an entry and on any share of a line. A value is written by its code, its name or an older name;
 * two projects and two accounts have one name; an account was renamed. A failure names its seed (LF_PLAY_SEED=7).
 */
import './helpers/dom';
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ActiveFilterChips } from '../components/ledger/ActiveFilterChips';
import { VirtualRow, type VirtualRowProps } from '../components/ledger/TransactionGridShared';
import { accountChoices, accountVolumes, entryLabel, projectNames } from '../areas/reports/domain/entryLabels';
import { valuesWithProjects } from '../areas/reports/domain/labelTitles';
import { ColumnChoices } from '../areas/reports/ui/ColumnChoices';
import { LedgerEngine } from '../kernel/ledger/LedgerEngine';
import { ledgerComplianceStats } from '../lib/forensicChecks';
import { IntentResolver } from '../lib/intentResolver';
import { TransactionQueryEngine } from '../lib/TransactionQueryEngine';
import { computeSavedViewMetrics } from '../lib/savedViewMetrics';
import { isSimulationTransaction } from '../lib/txFilters';
import { useLedgerStore } from '../stores/useLedgerStore';
import type { SavedViewFilter } from '../stores/useSavedViewsStore';
import type { ChartAccount, DimensionNode, FilterCriteria, Project, Transaction } from '../types';
import { setComponentWorkspace } from './helpers/componentFixtures';
import { dice, playsOf } from './helpers/dice';

afterEach(async () => { cleanup(); useLedgerStore.setState({ projects: [], dimensionNodes: [], accounts: [] }); const { getSupabase } = await import('../lib/db/client'); await getSupabase().auth.dispose(); });

/** the code of a value and all a line may say for it */
const VALUES: Record<'project' | 'class' | 'location', string[][]> = {
  project: [['p1', 'Kitchen', 'KITCHEN'], ['p2'], ['PAN', 'p3', 'Pantry', 'Old Pantry']],
  class: [['C1', 'Retail', 'retail'], ['C2', 'Wholesale']],
  location: [['L1', 'Haifa', 'Port'], ['L2', 'Eilat']],
};
const LABELS = ['project', 'class', 'location'] as const;
type Label = typeof LABELS[number];
const TITLES: Record<string, string> = { p1: 'Kitchen', p2: 'Kitchen (2)', PAN: 'Pantry', C1: 'Retail', C2: 'Wholesale', L1: 'Haifa', L2: 'Eilat' };
const projects = [{ id: 'p1', name: 'Kitchen', createdAt: '2026-01-01' }, { id: 'p2', name: 'Kitchen', createdAt: '2026-02-01' }, { id: 'p3', name: 'Pantry', createdAt: '2026-01-05' }] as unknown as Project[];
const saved = [['PAN', 'project', 'Pantry', 'Old Pantry'], ['C1', 'class', 'Retail'], ['C2', 'class', 'Wholesale'], ['L1', 'location', 'Haifa', 'Port'], ['L2', 'location', 'Eilat']]
  .map(([id, dimensionId, description, ...aliases]) => ({ id, dimensionId, description, aliases })) as DimensionNode[];
const nodes = valuesWithProjects(saved, projects);
const accounts = [['a1', '5000', 'Repairs'], ['a2', '5010', 'Repairs'], ['a3', '5020', 'Vehicles'], ['a4', '1010', 'Cash']].map(([id, code, name]) => ({ id, code, name, type: id === 'a4' ? 'asset' : 'expense', ...(id === 'a4' ? { category: 'Cash' } : {}) })) as unknown as ChartAccount[];
const NAMED = { a1: 'Repairs', a2: 'Repairs', a3: 'Vans', a4: 'Cash' } as const;

type Seen = Record<Label | 'account', Set<string>>;
function books(seed: number) {
  const { next, upTo, pick } = dice(seed), entries: Transaction[] = [], seen = new Map<string, Seen>();
  for (let e = 0; e < 60; e += 1) {
    const id = `e${e}`, has: Seen = { project: new Set(), class: new Set(), location: new Set(), account: new Set() };
    const say = (chance: number) => Object.fromEntries(LABELS.flatMap(label => {
      if (next() > chance) return [];
      const says = pick(VALUES[label]);
      has[label].add(says[0]);
      return [[label, pick(says)]];
    }));
    const lines = Array.from({ length: 1 + upTo(3) }, () => {
      const accountId = pick(['a1', 'a2', 'a3', 'a4'] as const), amountCents = 100 * upTo(50);
      has.account.add(accountId);
      const line = { accountId, accountName: NAMED[accountId], amountCents };
      return next() < 0.3 ? { ...line, splitAllocations: [{ weight: 0.5, dimensions: say(0.4) }, { weight: 0.5, dimensions: say(0.4) }] } : { ...line, dimensions: say(0.3) };
    });
    entries.push({ id, date: '2026-03-01', description: id, status: 'completed', type: 'actual', currency: 'USD', totalAmountCents: 100, lines } as unknown as Transaction);
    seen.set(id, has);
  }
  return { entries, seen };
}

for (const seed of playsOf([1, 2, 3, 4, 5, 6])) test(`every filter finds the entries counted by hand (seed ${seed})`, () => {
  const { entries, seen } = books(seed), normalized = LedgerEngine.normalize(entries);
  const found = (filterCriteria: FilterCriteria, searchTerm = '') => TransactionQueryEngine.query({
    normalized, filterCriteria, searchTerm, accounts, activeView: null, dimensionNodes: nodes, currency: 'USD', thresholds: { avg: 0, totalVolume: 0, percentiles: { top10: 0, top25: 0, bottom10: 0 } },
  }).map(t => t.id).sort((a, b) => a.localeCompare(b));
  const counted = (is: (has: Seen) => boolean) => [...seen].filter(([, has]) => is(has)).map(([id]) => id).sort((a, b) => a.localeCompare(b));
  const KEYS = { project: 'selectedProjects', class: 'selectedClasses', location: 'selectedLocations' } as const;
  for (const label of LABELS) {
    const codes = VALUES[label].map(says => says[0]), choices = entryLabel(label, nodes).choices(entries);
    assert.equal(new Set(choices.map(c => c.value)).size, choices.length);
    const present = codes.filter(code => [...seen.values()].some(has => has[label].has(code)));
    assert.deepEqual(new Map(choices.filter(c => c.value).map(c => [c.value, c.title])), new Map(present.map(code => [code, TITLES[code]])), `${label}: each value once, by its name`);
    for (const says of VALUES[label]) for (const text of says) assert.deepEqual(found({ [KEYS[label]]: [text] }), counted(has => has[label].has(says[0])), `${label} ${text}`);
    assert.deepEqual(found({ [KEYS[label]]: [codes[0], codes[1]] }), counted(has => has[label].has(codes[0]) || has[label].has(codes[1])), `${label}: either`);
    for (const none of ['', 'Unspecified']) assert.deepEqual(found({ [KEYS[label]]: [none] }), counted(has => !has[label].size), `${label}: none`);
    assert.deepEqual(found({ [KEYS[label]]: [codes[0], ''] }), counted(has => has[label].has(codes[0]) || !has[label].size), `${label}: one or none`);
  }
  assert.deepEqual(found({ project: 'p2', selectedClasses: ['C1'], selectedCategories: ['a3'] }), counted(has => has.project.has('p2') && has.class.has('C1') && has.account.has('a3')), 'all of them together');
  for (const id of ['a1', 'a2', 'a3', 'a4']) assert.deepEqual(found({ selectedCategories: [id] }), counted(has => has.account.has(id)), id);
  assert.deepEqual(found({ category: 'Repairs' }), counted(has => has.account.has('a1') || has.account.has('a2')), 'a name: both accounts that have it');
  assert.deepEqual(accountChoices(entries, accounts).map(c => c.title), ['Cash', 'Repairs (5000)', 'Repairs (5010)', 'Vehicles']);
  // a typed word finds an account on any line, by its name and code of today
  for (const [word, ids] of [['vehicles', ['a3']], ['5010', ['a2']], ['repairs', ['a1', 'a2']], ['1010', ['a4']]] as const) assert.deepEqual(found({}, word), counted(has => ids.some(id => has.account.has(id))), `the word ${word}`);
  assert.equal(ledgerComplianceStats(entries)[1].count, counted(has => !has.project.size).length, 'entries without a project');
  // a saved view: the list it opens and the figure on its card hold the same entries, the ones counted by hand
  const viewed = (filter: SavedViewFilter, want: (has: Seen) => boolean) => {
    const list = TransactionQueryEngine.query({ normalized, filterCriteria: null, searchTerm: '', accounts, activeView: { filter }, dimensionNodes: nodes, currency: 'USD', thresholds: { avg: 0, totalVolume: 0, percentiles: { top10: 0, top25: 0, bottom10: 0 } } });
    const said = JSON.stringify(filter), card = computeSavedViewMetrics({ id: 'v', name: 'v', createdAt: '', updatedAt: '', filter }, entries, accounts, [], [], 'USD', { dimensions: [], nodes });
    assert.deepEqual(list.map(t => t.id).sort((a, b) => a.localeCompare(b)), counted(want), `list ${said}`);
    assert.equal(card.matchingCount, counted(want).length, `card ${said}`);
  };
  for (const id of ['a1', 'a2', 'a3', 'a4']) viewed({ accountIds: [id] }, has => has.account.has(id));
  for (const id of ['p1', 'p2']) viewed({ projectId: id, accountIds: ['a1', 'a3'] }, has => has.project.has(id) && (has.account.has('a1') || has.account.has('a3')));
  viewed({ projectId: 'p3' }, has => has.project.has('PAN'));
  viewed({ type: 'expense', status: 'posted' }, has => ['a1', 'a2', 'a3'].some(id => has.account.has(id)));
  viewed({ type: 'income' }, () => false);
  viewed({ isTaxDeductibleOnly: true }, () => false);
  viewed({ cashOnly: true }, has => has.account.has('a4'));
  viewed({ accountTypes: ['asset'] }, has => has.account.has('a4'));
  // the totals by account: each line on its own account, an entry counted once on each
  const moved = new Map<string, number>();
  for (const line of entries.flatMap(tx => tx.lines)) moved.set(line.accountId, (moved.get(line.accountId) || 0) + line.amountCents);
  const volumes = accountVolumes(entries, accounts, 'USD');
  assert.deepEqual(new Map(volumes.map(row => [row.id, [row.value, row.count]])), new Map([...moved].map(([id, cents]) => [id, [cents, counted(has => has.account.has(id)).length]])));
  assert.equal(new Set(volumes.map(row => row.name)).size, 4, 'two accounts of one name are two rows');
});

test('a word finds every entry it answers, also when one entry holds the word as it stands', () => {
  const entry = (id: string, accountName: string, more: object = {}) => ({ id, date: '2026-03-01', description: id, status: 'completed', type: 'actual', currency: 'USD', totalAmountCents: 100, lines: [{ accountId: 'a4', accountName: 'Cash', amountCents: -100 }, { accountId: 'a3', accountName, amountCents: 100 }], ...more }) as unknown as Transaction;
  const entries = [entry('new', 'Vehicles'), entry('old', 'Vans'), entry('amount', 'Vans', { totalAmountCents: 502000, lines: [{ accountId: 'a4', accountName: 'Cash', amountCents: 502000 }] }),
    entry('plan', 'Vehicles', { type: 'forecast' }), entry('other', 'Vehicles', { status: 'pending' })];
  const found = (searchTerm: string, view: object | null = null) => TransactionQueryEngine.query({
    normalized: LedgerEngine.normalize(entries), filterCriteria: {}, searchTerm, accounts, activeView: view as never, dimensionNodes: nodes, currency: 'USD', thresholds: { avg: 0, totalVolume: 0, percentiles: { top10: 0, top25: 0, bottom10: 0 } },
  }).map(t => t.id).sort((a, b) => a.localeCompare(b));
  const plans = entries.filter(tx => isSimulationTransaction(tx)).map(tx => tx.id);
  assert.deepEqual(plans, ['plan']);
  assert.deepEqual(found('vehicles'), ['new', 'old', 'other'], 'the entry whose line still has the old name too, and no forecast');
  assert.deepEqual(found('5020'), ['amount', 'new', 'old', 'other'], 'an account code, and an amount with those digits');
  assert.deepEqual(found('amount'), ['amount'], 'nothing else answers this word');
  assert.deepEqual(found('vehicles', { id: 'v', name: 'Waiting', filter: { status: 'pending' } }), ['other'], 'inside a saved view, only its entries');
});

test('a typed question names a project by its name or an older one, the longest first, and never by a code', () => {
  const names = projectNames([{ name: 'Kitchen' }, { name: 'Kitchen North' }, { name: 'A' }], saved);
  const asked = (question: string) => IntentResolver.resolve(question, [], names, 'USD').project;
  assert.equal(asked('costs for kitchen north in march'), 'Kitchen North');
  assert.equal(asked('what did the old pantry cost'), 'Old Pantry');
  assert.equal(asked('all of project a'), 'A');
  assert.equal(asked('bank charges'), undefined);
  assert.equal(asked('what is pan'), undefined);
});

test('an entry shows its projects by name; a click asks for the one it shows, and an edit left as it was changes nothing', () => {
  setComponentWorkspace('owner', 'USD');
  const line = (project: string) => ({ accountId: 'a1', accountName: 'Repairs', amountCents: 100, dimensions: { project } });
  const tx = { id: 't', date: '2026-03-01', description: 'Paint', status: 'completed', type: 'actual', balanceCents: 0, lines: [line('p2'), line('Old Pantry')] };
  const asked: string[] = [], updates: unknown[] = [];
  const data = (editing: boolean) => ({
    transactions: [tx], selectedIds: new Set(), focusedCell: null, editingCell: editing ? { id: 't', field: 'project' } : null, anomalyMap: new Map(), deterministicConflicts: new Map(), hiddenColumns: new Set(),
    onProjectClick: (value: string) => asked.push(value), projectLabel: entryLabel('project', nodes), onUpdate: (...update: unknown[]) => updates.push(update), setFocusedCell: () => {}, setEditingCell: () => {}, formatCurrency: String, gridCols: '1fr', searchTerm: '',
  }) as unknown as VirtualRowProps['data'];
  const view = render(<VirtualRow index={0} style={{}} data={data(false)} />);
  fireEvent.click(screen.getByRole('button', { name: 'Kitchen (2) +1' }));
  assert.deepEqual(asked, ['p2']);
  view.rerender(<VirtualRow index={0} style={{}} data={data(true)} />);
  const editor = screen.getByLabelText('Transaction project') as HTMLInputElement;
  assert.equal(editor.value, 'Kitchen (2); Pantry');
  fireEvent.keyDown(editor, { key: 'Enter' });
  assert.deepEqual(updates, []);
});

test('the values to tick have names, and the chips say those names', () => {
  setComponentWorkspace('owner', 'USD');
  useLedgerStore.setState({ projects, dimensionNodes: saved, accounts });
  const ticked: string[] = [];
  render(<>
    <ColumnChoices id="x" choices={[{ value: '', title: '' }, { value: 'p2', title: 'Kitchen (2)' }]} chosen={['p2']} nameless="Unassigned" label={title => `Project ${title}`} onToggle={value => ticked.push(value)} />
    <ActiveFilterChips filters={{ selectedProjects: ['p2', ''], selectedLocations: ['L1'], selectedCategories: ['a3'] }} search="" onFilters={() => {}} onSearch={() => {}} />
  </>);
  assert.equal((screen.getByLabelText('Project Kitchen (2)') as HTMLInputElement).checked, true);
  fireEvent.click(screen.getByLabelText('Project Unassigned'));
  assert.deepEqual(ticked, ['']);
  const chips = screen.getAllByRole('button').map(button => button.getAttribute('aria-label') || '');
  for (const name of ['Kitchen (2)', 'Unassigned', 'Haifa', 'Vehicles']) assert.ok(chips.some(text => text.startsWith('Remove ') && text.endsWith(`: ${name} filter`)), name);
});

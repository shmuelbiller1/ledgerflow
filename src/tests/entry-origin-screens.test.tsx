/** "How it was entered" on the screens (docs/PLAN.md §20 step 1): the filter, its chip, the history page and the download. */
import './helpers/dom';
import test, { afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import React, { useState } from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ENTRY_CHANNELS, entryOriginFilterOf, ORIGIN_NOT_RECORDED } from '../lib/entryOrigin';
import { TransactionQueryEngine } from '../lib/TransactionQueryEngine';
import { ActiveFilterChips } from '../components/ledger/ActiveFilterChips';
import { EntryOriginSelect } from '../components/ledger/EntryOriginSelect';
import AuditTrail from '../components/forensics/AuditTrail';
import { useUIStore } from '../stores/useUIStore';
import type { AuditLog, FilterCriteria, Transaction } from '../types';

afterEach(() => { cleanup(); mock.restoreAll(); useUIStore.setState({ language: 'en' }); });

const entry = (id: string, currency: string, entryOrigin?: unknown) => ({
  id, date: '2026-10-18', description: id, currency, totalAmountCents: 5000, type: 'actual', status: 'completed',
  lines: [{ accountId: 'a', amountCents: 5000 }, { accountId: 'b', amountCents: -5000 }], _normalized: { absAmount: 50, sanitizedDescription: id }, ...(entryOrigin ? { entryOrigin } : {}),
}) as unknown as Transaction;
const entries = [entry('typed', 'USD', { via: 'person' }), entry('bank', 'JPY', { via: 'bank_line', from: { kind: 'bankLine', id: 'l1' } }),
  entry('till', 'KWD', { via: 'api', app: 'Till' }), entry('old', 'USD'), entry('odd', 'USD', { via: 'made_up' })];
const found = (filterCriteria: FilterCriteria) => TransactionQueryEngine.query({
  normalized: entries as never[], filterCriteria, searchTerm: '', accounts: [], activeView: null, dimensionNodes: [], reverseDimensionIndex: new Map(),
  thresholds: { avg: 0, totalVolume: 0, percentiles: { top10: 0, top25: 0, bottom10: 0 } },
}).map(t => (t as Transaction).id).sort();

test('each way in finds its own entries; an older or unreadable mark is "not recorded", never a guess', () => {
  assert.deepEqual(found({ enteredVia: 'person' }), ['typed']);
  assert.deepEqual(found({ enteredVia: 'bank_line' }), ['bank']);
  assert.deepEqual(found({ enteredVia: 'api' }), ['till']);
  assert.deepEqual(found({ enteredVia: ORIGIN_NOT_RECORDED }), ['odd', 'old']);
  assert.deepEqual(found({}), ['bank', 'odd', 'old', 'till', 'typed']);
  assert.equal(entryOriginFilterOf({ entryOrigin: 'person' }), ORIGIN_NOT_RECORDED);
});

function Harness() {
  const [filters, setFilters] = useState<FilterCriteria>({ startDate: '2026-01-01' });
  return <>
    <EntryOriginSelect value={filters.enteredVia} onChange={enteredVia => setFilters({ ...filters, enteredVia })} />
    <ActiveFilterChips filters={filters} search="" onFilters={setFilters} onSearch={() => {}} />
    <output>{JSON.stringify(filters)}</output>
  </>;
}
test('the filter offers every way in, shows as a chip in plain words, and is taken off again', () => {
  render(<Harness />);
  const select = screen.getByRole('combobox', { name: 'How it was entered' }) as HTMLSelectElement;
  assert.deepEqual([...select.options].map(o => o.value), ['', ...ENTRY_CHANNELS, ORIGIN_NOT_RECORDED]);
  fireEvent.change(select, { target: { value: 'bank_line' } });
  fireEvent.click(screen.getByRole('button', { name: 'Remove How it was entered: From a bank line filter' }));
  assert.equal(select.value, '');
  fireEvent.change(select, { target: { value: 'api' } });
  fireEvent.change(select, { target: { value: '' } });
  assert.deepEqual(JSON.parse(screen.getByRole('status').textContent || '{}'), { startDate: '2026-01-01' });
});

test('the history page filters by it, and "not recorded" lists entries only', async () => {
  // the list draws only the rows that fit: a card is 100px in a 2000px box
  mock.method(HTMLElement.prototype, 'getBoundingClientRect', function (this: HTMLElement) {
    const height = this.className.includes('p-5') ? 100 : 2000;
    return { x: 0, y: 0, top: 0, left: 0, right: 1200, bottom: height, width: 1200, height, toJSON: () => ({}) };
  });
  const log = (id: string, entityType: string, entryOrigin?: unknown) => ({ id, uid: 'u', action: 'CREATE', entityType, entityId: id, timestamp: '2026-10-18T10:00:00Z',
    details: { description: `made ${id}`, ...(entryOrigin ? { entryOrigin } : {}) } }) as AuditLog;
  render(<AuditTrail auditLogs={[log('typed', 'transaction', { via: 'person' }), log('till', 'transaction', { via: 'api', app: 'Till' }), log('old', 'transaction'), log('shop', 'contact')]} />);
  const shown = () => ['typed', 'till', 'old', 'shop'].filter(id => screen.queryByText(new RegExp(`made ${id}`), { selector: 'p' }));
  const choose = (value: string) => fireEvent.change(screen.getByRole('combobox', { name: 'How it was entered' }), { target: { value } });
  await waitFor(() => assert.deepEqual(shown(), ['typed', 'till', 'old', 'shop']));
  choose('api');
  assert.deepEqual(shown(), ['till']);
  assert.ok(screen.getByText('By an API key: Till'));
  choose(ORIGIN_NOT_RECORDED);
  assert.deepEqual(shown(), ['old']);
  choose('bank_line');
  fireEvent.click(screen.getByRole('button', { name: 'Clear the search' }));
  assert.equal(shown().length, 4);
});

test('Hebrew readers get Hebrew words', async () => {
  useUIStore.setState({ language: 'he' });
  render(<EntryOriginSelect value="bank_line" onChange={() => {}} />);
  assert.ok(await screen.findByRole('option', { name: 'משורת בנק' }));
});

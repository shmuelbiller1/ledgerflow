/**
 * ARCH-2: one dimension representation. Lines are stored with every label in their `dimensions` map, and without the
 * legacy fields (`class`, `location`, `project`, `department`): step 3, one copy. Old rows that only carry the
 * legacy fields and new rows that only carry the map give the same report figures.
 */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { canonicalEntryDimensions, canonicalLineDimensions } from '../lib/canonicalLineDimensions';
import { getLineDimension } from '../lib/dimensionUtils';
import { scopeTransactionsToLabel } from '../lib/reportLabelScope';
import { createLabelSearch } from '../lib/labelSearch';
import { worldValuesOfEntry } from '../lib/periodLock';
import { ledgerCreate } from '../server/services/ledgerDoor';
import type { Transaction, TransactionLine } from '../types';

const entry = (lines: TransactionLine[], id = 'tx'): Transaction => ({
  id, uid: 'u', workspaceId: 'ws', date: '2026-12-01', description: 'e', totalAmountCents: 1000, currency: 'USD',
  status: 'completed', type: 'actual', lines,
});

describe('ARCH-2: the dimensions map is authoritative', () => {
  test('a legacy-only line gains the map, and the legacy fields go', () => {
    const line = canonicalLineDimensions({ accountId: 'a', amountCents: 1, project: 'House 1', department: 'Ops' } as TransactionLine);
    assert.deepEqual(line.dimensions, { project: 'House 1', department: 'Ops' });
    assert.deepEqual(Object.keys(line).sort(), ['accountId', 'amountCents', 'dimensions']);
  });

  test('when the two disagree the map wins and the legacy field goes', () => {
    const line = canonicalLineDimensions({ accountId: 'a', amountCents: 1, project: 'Old', dimensions: { project: 'New' } } as TransactionLine);
    assert.equal('project' in line, false);
    assert.equal(line.dimensions?.project, 'New');
    assert.equal(getLineDimension(line, undefined, 'project'), 'New');
  });

  test('a line already canonical, or with no labels, is returned unchanged (same object)', () => {
    const plain = { accountId: 'a', amountCents: 1 } as TransactionLine;
    assert.equal(canonicalLineDimensions(plain), plain);
    const ok = { accountId: 'a', amountCents: 1, dimensions: { project: 'P', fund: 'F' } } as TransactionLine;
    assert.equal(canonicalLineDimensions(ok), ok);
    const e = entry([plain]);
    assert.equal(canonicalEntryDimensions(e), e);
  });

  test('"Unassigned" and blank legacy values do not become labels', () => {
    const line = canonicalLineDimensions({ accountId: 'a', amountCents: 1, project: 'Unassigned', department: '  ' } as TransactionLine);
    assert.equal(line.dimensions, undefined);
    assert.deepEqual(Object.keys(line).sort(), ['accountId', 'amountCents']);
  });

  test('a label written with a capital is that label, on the line, its shares and the heading (#1671 BUG-25)', () => {
    const typed = { ...entry([
      { accountId: 'exp', amountCents: 1000, dimensions: { Branch: 'NYC', Class: 'Other' }, class: 'Ops' },
      { accountId: 'exp', amountCents: 500, dimensions: { Branch: 'NYC', branch: 'LA' }, splitAllocations: [{ weight: 1, dimensions: { BRANCH: 'Rome' } }] },
      { accountId: 'cash', amountCents: -1500 },
    ] as TransactionLine[]), dimensions: { Branch: 'Oslo' } };
    const stored = canonicalEntryDimensions(typed);
    assert.deepEqual(stored.lines!.map(l => l.dimensions), [{ branch: 'NYC', class: 'Other' }, { branch: 'LA' }, undefined]);
    assert.deepEqual([stored.lines![1].splitAllocations![0].dimensions, stored.dimensions], [{ branch: 'Rome' }, { branch: 'Oslo' }]);
    assert.deepEqual(stored.lines!.map(l => getLineDimension(l, stored, 'branch')), ['NYC', 'LA', 'Oslo']);
  });

  test('a row saved with the capital, and the entry that undoes it, are in the same branch', () => {
    const line = { accountId: 'exp', amountCents: 1000, dimensions: { Branch: 'NYC' } } as TransactionLine;
    const shared = { ...line, dimensions: {}, splitAllocations: [{ weight: 0.5, dimensions: { Branch: 'NYC' } }, { weight: 0.5, dimensions: { Branch: 'LA' } }] } as TransactionLine;
    const old = entry([line, shared]);
    const undone = canonicalEntryDimensions(entry([line, shared].map(l => ({ ...l, amountCents: -l.amountCents }))));
    const inBranch = (rows: Transaction[], value: string) =>
      scopeTransactionsToLabel(rows, { dimensionId: 'branch', value }, undefined, 'USD').flatMap(t => t.lines || []).reduce((s, l) => s + l.amountCents, 0);
    assert.deepEqual([inBranch([old], 'NYC'), inBranch([old], 'LA'), inBranch([old, undone], 'NYC'), inBranch([old, undone], 'LA')], [1500, 500, 0, 0]);
    assert.equal(createLabelSearch([]).finds(old, 'NYC', 'branch'), true);
  });

  test('a closed company is closed for an entry that writes its label with a capital', () => {
    const books = { dimensions: [{ id: 'company', isWorld: true }] };
    assert.deepEqual(worldValuesOfEntry(entry([{ accountId: 'exp', amountCents: 1, dimensions: { Company: 'Sub 1' } }, { accountId: 'cash', amountCents: -1, dimensions: { company: 'Sub 2' } }]), books), ['Sub 1', 'Sub 2']);
  });

  test('the ledger door stores canonical lines', () => {
    let stored: Record<string, unknown> | undefined;
    const t = { create: (_ref: unknown, data: Record<string, unknown>) => { stored = data; } };
    ledgerCreate(t, {}, entry([
      { accountId: 'exp', amountCents: 1000, project: 'House 1' },
      { accountId: 'cash', amountCents: -1000 },
    ]) as unknown as Record<string, unknown>);
    const lines = (stored?.lines ?? []) as TransactionLine[];
    assert.deepEqual(lines[0].dimensions, { project: 'House 1' });
    assert.equal(lines[1].dimensions, undefined);
  });

  test('old rows and new rows give the same report figures', () => {
    const oldRows = [
      entry([{ accountId: 'exp', amountCents: 700, project: 'House 1', department: 'Ops' }, { accountId: 'exp', amountCents: 300, project: 'House 2' }, { accountId: 'cash', amountCents: -1000 }], 'old'),
    ];
    const newRows = [
      entry([{ accountId: 'exp', amountCents: 700, dimensions: { project: 'House 1', department: 'Ops' } }, { accountId: 'exp', amountCents: 300, dimensions: { project: 'House 2' } }, { accountId: 'cash', amountCents: -1000 }], 'new'),
    ];
    const total = (rows: Transaction[], dimensionId: string, value: string) =>
      scopeTransactionsToLabel(rows, { dimensionId, value }, undefined, 'USD').flatMap(t => t.lines || []).reduce((s, l) => s + l.amountCents, 0);
    for (const [dim, value] of [['project', 'House 1'], ['project', 'House 2'], ['department', 'Ops']] as const) {
      assert.equal(total(oldRows, dim, value), total(newRows, dim, value), `${dim}=${value}`);
      assert.equal(total(oldRows.map(canonicalEntryDimensions), dim, value), total(newRows, dim, value), `${dim}=${value} after canonicalising`);
    }
    assert.equal(total(newRows, 'project', 'House 1'), 700);
  });
});

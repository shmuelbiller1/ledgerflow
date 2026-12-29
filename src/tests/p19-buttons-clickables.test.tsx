/**
 * #1333 P1.9: buttons and custom clickables by area.
 *
 * Reports/Settings batch: report screens had many copies of the tonal and primary buttons with
 * one-off classes. Several copies had no disabled style, so a disabled export/action button looked
 * active. They now use the shared .btn-tonal / .btn-primary classes. ToolsCatalog's card action is
 * also a real button with its own click handler and disabled state for backlog tools.
 */
import './helpers/dom';
import test, { afterEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import fs from 'node:fs';
import { join } from 'node:path';
import { cleanup, render, screen } from '@testing-library/react';
import BankHolidaysReportView from '../components/reporting/BankHolidaysReportView';
import AgedReceivablesByRepReportView from '../components/reporting/AgedReceivablesByRepReportView';
import { setComponentWorkspace } from './helpers/componentFixtures';
import { stubFetch } from './helpers/dom';
import { useAuthStore } from '../stores/useAuthStore';
import { useLedgerStore } from '../stores/useLedgerStore';
import { useDataNeedsStore } from '../stores/useDataNeedsStore';
import { getSupabase } from '../lib/db/client';

const OLD_REPORT_CLASSES = [
  'min-h-11 px-4 rounded border border-[var(--line)]',
  'min-h-11 px-4 rounded border border-[var(--line)] disabled:opacity-50',
  'min-h-11 px-4 rounded border border-[var(--line)] text-sm font-semibold disabled:opacity-50 disabled:cursor-not-allowed',
  'min-h-11 px-4 rounded border border-[var(--line)] text-sm',
  'min-h-11 px-4 rounded border border-[var(--line)] text-sm font-medium',
  'min-h-11 px-4 rounded border border-[var(--line)] text-sm font-medium disabled:opacity-50',
  'min-h-11 px-4 rounded border border-[var(--line)] font-semibold disabled:opacity-40',
  'min-h-11 px-4 py-2 text-sm font-semibold rounded-lg border border-[var(--line)] text-[var(--text)] hover:bg-[var(--elevated)] inline-flex items-center gap-2',
  'min-h-11 rounded-xl border border-[var(--line)] px-4 py-2 text-sm font-semibold disabled:opacity-40',
  'min-h-11 px-4 rounded border border-[var(--line)] bg-[var(--panel)] text-sm font-semibold hover:bg-[var(--surface)]',
  'inline-flex min-h-11 items-center gap-2 rounded-xl border border-[var(--line)] px-4 py-2 text-sm font-semibold',
  'min-h-11 px-4 py-2 text-sm font-semibold rounded-lg bg-[var(--brass)] hover:bg-[var(--brass-hover)] text-[var(--on-brass)] inline-flex items-center gap-1.5',
  'min-h-11 px-4 py-2 text-sm font-semibold rounded-lg bg-[var(--brass)] hover:bg-[var(--brass-hover)] text-[var(--on-brass)] inline-flex items-center gap-1.5 disabled:opacity-50',
  'min-h-11 px-4 py-2 rounded-lg bg-[var(--brass)] text-[var(--ink)] text-sm font-bold disabled:opacity-50',
  'inline-flex min-h-11 items-center gap-2 rounded-xl bg-[var(--brass)] px-4 py-2 text-sm font-bold text-[var(--ink)]',
];

describe('P1.9 report buttons use the shared button family', () => {
  test('no report screen keeps a hand-rolled tonal or primary button copy', () => {
    const dir = join(process.cwd(), 'src/components/reporting');
    const remaining: string[] = [];
    for (const name of fs.readdirSync(dir)) {
      if (!name.endsWith('.tsx')) continue;
      const source = fs.readFileSync(join(dir, name), 'utf8');
      for (const oldClass of OLD_REPORT_CLASSES) {
        if (source.includes(`className="${oldClass}"`)) remaining.push(`${name}: ${oldClass}`);
      }
    }
    assert.deepEqual(remaining, [], 'report action buttons must use btn-tonal or btn-primary');
    const css = fs.readFileSync(join(process.cwd(), 'src/index.css'), 'utf8');
    const family = css.match(/\.btn-primary, \.btn-tonal, \.btn-quiet, \.btn-danger, \.btn-icon\s*\{([^}]*)\}/s);
    assert.ok(family && family[1].includes('disabled:opacity-50'), 'the shared button family supplies the disabled look');
  });

  test('reporting does not fill a primary button brass with the ink token', () => {
    const dir = join(process.cwd(), 'src/components/reporting');
    const bad: string[] = [];
    for (const name of fs.readdirSync(dir)) {
      if (!name.endsWith('.tsx')) continue;
      const source = fs.readFileSync(join(dir, name), 'utf8');
      if (/className="[^"]*bg-\[var\(--brass\)\][^"]*text-\[var\(--ink\)\]/.test(source)) bad.push(name);
    }
    assert.deepEqual(bad, [], 'brass fills use text-[var(--on-brass)] through btn-primary');
  });

  test('ToolsCatalog open action is a real button with its own handler and disabled backlog state', () => {
    const source = fs.readFileSync(join(process.cwd(), 'src/components/platform/ToolsCatalog.tsx'), 'utf8');
    assert.match(source, /<button type="button" disabled=\{!tool\.implemented\}/);
    assert.match(source, /onClick=\{event => \{ event\.stopPropagation\(\); if \(tool\.implemented\) setActiveSandbox\(/);
  });
});

describe('P1.9 rendered report export buttons', () => {
  afterEach(async () => {
    cleanup();
    getSupabase().realtime.disconnect();
    await getSupabase().auth.dispose();
  });

  test('aged receivables export button uses btn-tonal and is disabled when there are no rows', () => {
    stubFetch(404);
    useAuthStore.setState({
      isGuest: false, user: { uid: 'u1' }, currentWorkspaceId: 'w1',
      workspaces: [{ id: 'w1', name: 'W', currency: 'USD', uid: 'u1', salesReps: [] }],
    } as never);
    useDataNeedsStore.setState({ failed: {} as never });
    useLedgerStore.setState({ customers: [], invoices: [], truncatedCollections: {} } as never);
    render(<AgedReceivablesByRepReportView />);
    const exportButton = screen.getByRole('button', { name: 'Export CSV' });
    assert.match(exportButton.className, /\bbtn-tonal\b/);
    assert.equal((exportButton as HTMLButtonElement).disabled, true);
  });

  test('bank holidays export button uses the shared tonal class when rows are ready', () => {
    stubFetch(404);
    setComponentWorkspace('owner');
    render(<BankHolidaysReportView />);
    const exportButton = screen.getByRole('button', { name: 'Export CSV' });
    assert.match(exportButton.className, /\bbtn-tonal\b/);
    assert.equal((exportButton as HTMLButtonElement).disabled, false);
  });
});

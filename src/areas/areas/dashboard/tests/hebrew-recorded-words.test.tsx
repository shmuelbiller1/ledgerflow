/**
 * The screen may be in Hebrew; what is kept in the books, what goes into a file for an auditor, and what the app decides
 * by reading a refusal of the server may not depend on that.
 */
import { stubFetchWithBodies } from './helpers/dom';
import test, { afterEach, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import EstimateDepositDialog from '../components/sales/EstimateDepositDialog';
import AuditTrailView from '../components/ledger/AuditTrailView';
import PayRunApprovals from '../components/hr/PayRunApprovals';
import { auditDescription, recordedDescription } from '../lib/auditFormat';
import { auditLogRows, periodLockRows } from '../lib/auditEvidencePack';
import { serverAnswersReady } from '../locales/serverAnswer';
import { fillPlaceholders, setChosenLanguage, type TextValues } from '../locales/table';
import ScreenHelpHeader from '../components/support/ScreenHelpHeader';
import { useUIStore } from '../stores/useUIStore';
import { useLedgerStore } from '../stores/useLedgerStore';
import { markComponentCollectionsLoaded, setComponentWorkspace } from './helpers/componentFixtures';
import { makeChartAccount } from './fixtures';
import type { AuditLog, Estimate, PayRun } from '../types';

const RECORDED = 'Merged "4000 Sales" into "4100 Services": 12 records moved';
const log = { id: 'a1', workspaceId: 'component-workspace', uid: 'u1', userEmail: 'sam@example.com', action: 'account.merge', entityType: 'account', entityId: '4000', details: { description: RECORDED }, timestamp: '2026-10-02T12:00:00.000Z' };
const inHebrew = /[\u05d0-\u05ea]/;

describe('with the screen in Hebrew', () => {
  beforeEach(async () => {
    useUIStore.setState({ language: 'he' }); // the screens draw in the store's language
    setChosenLanguage('he');
    await serverAnswersReady();
    setComponentWorkspace('owner', 'USD');
  });
  afterEach(() => { cleanup(); useUIStore.setState({ language: 'en' }); setChosenLanguage('en'); });

  test('the evidence pack holds the recorded words, the screen the Hebrew ones', () => {
    assert.match(auditDescription(log), inHebrew);
    assert.equal(recordedDescription(log), RECORDED);
    const period = { from: '2026-10-01', to: '2026-10-31' };
    assert.equal(auditLogRows([log], period)[0].at(-1), RECORDED);
    const locks = periodLockRows({ id: 'component-workspace' }, [{ ...log, action: 'PERIOD_CLOSE' }], period);
    assert.equal(locks.at(-1)?.[3], RECORDED);
  });

  test('the audit trail file holds the recorded words, and a search finds a line by either text', async t => {
    const files: Blob[] = [];
    t.mock.method(URL, 'createObjectURL', (file: Blob) => { files.push(file); return 'blob:test'; });
    t.mock.method(URL, 'revokeObjectURL', () => {});
    markComponentCollectionsLoaded('auditLogs');
    const { container } = render(<AuditTrailView auditLogs={[log as unknown as AuditLog]} />);
    const search = container.querySelector('input') as HTMLInputElement;
    // the file holds the lines the search found
    const fileFor = async (words: string) => {
      fireEvent.change(search, { target: { value: words } });
      fireEvent.click(container.querySelector('button') as HTMLButtonElement);
      return files.at(-1)!.text();
    };
    const line = 'Merged ""4000 Sales"" into ""4100 Services"": 12 records moved';
    assert.match(auditDescription(log), inHebrew);
    for (const words of ['', '12 records moved', auditDescription(log).slice(-10)]) {
      const csv = await fileFor(words);
      assert.ok(csv.includes(line), `searched for "${words}": ${csv}`);
      assert.doesNotMatch(csv, inHebrew);
    }
    assert.ok(!(await fileFor('nothing like this')).includes(line));
    assert.equal(files.length, 4);
  });

  test('the memo of a deposit is saved in the words the books always use', async () => {
    useLedgerStore.setState({ accounts: [makeChartAccount({ id: 'bank', code: '1000', name: 'Checking', type: 'asset', category: 'Cash' })] });
    const calls = stubFetchWithBodies(200, { status: 'success', data: { paymentId: 'p' } });
    const estimate = { id: 'e1', uid: 'u', workspaceId: 'component-workspace', customerId: 'c1', customerName: 'Acme', number: 'E-1', amountCents: 100000, date: '2026-09-01', status: 'accepted', lines: [], createdAt: '' } as Estimate;
    render(<EstimateDepositDialog estimate={estimate} onClose={() => {}} />);
    await act(async () => { fireEvent.click(screen.getAllByRole('button').at(-1)!); });
    const sent = calls.filter(call => call.url === '/api/v1/payments');
    assert.equal(sent.length, 1);
    assert.equal((sent[0].body as { memo: string }).memo, 'Deposit for estimate E-1');
  });

  test('a second pay run of the same date is still asked about, and approved after a yes', async t => {
    const asked: string[] = [];
    t.mock.method(window, 'confirm', (question: string) => { asked.push(question); return true; });
    const run = { id: 'r1', workspaceId: 'component-workspace', uid: 'someone-else', date: '2026-10-15', status: 'awaiting_approval', employees: [], createdAt: '' } as unknown as PayRun;
    useLedgerStore.setState({ payRuns: [run] });
    markComponentCollectionsLoaded('payRuns');
    const calls = stubFetchWithBodies(409, { message: 'A pay run on 2026-10-15 is already posted; post another only if it is meant (for example a bonus run)' });
    const { container } = render(<PayRunApprovals />);
    const sent = () => calls.filter(call => call.url.endsWith('/pay-runs/r1/approve')).map(call => call.body);
    for (const button of container.querySelectorAll('button')) if (sent().length === 0) await act(async () => { fireEvent.click(button); });
    await waitFor(() => assert.deepEqual(sent(), [{}, { again: true }]));
    assert.equal(asked.length, 1);
    assert.match(asked[0], inHebrew);
  });

  test('the help button names the page in Hebrew', () => {
    render(<ScreenHelpHeader activeTab="reconciliation" />);
    assert.doesNotMatch(screen.getByRole('button').getAttribute('aria-label') || '', /[a-z]/i);
  });

  test('an old record with a missing value leaves its place empty', () => {
    const old = { years: undefined } as unknown as TextValues;
    assert.equal(fillPlaceholders('{years} yr', old), ' yr');
  });
});

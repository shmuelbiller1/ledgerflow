/**
 * Audit #1002 follow-ups: the dated product exemption (UT-01), payroll posting in the lender package (PY-01),
 * the local taxes a pay run leaves out, imported-payroll years in the 1099 worksheet, and the read-only historic
 * exposure scan (ID-01 duplicate postings, CL-01 1:1 foreign rates, MU-01 minor-unit scale).
 */
import './helpers/dom';
import test, { afterEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { productIsExempt } from '../areas/tax/domain/tax/usProductTaxability';
import { buildLenderReadyPackage } from '../lib/lenderReadyPackage';
import { LocalTaxNotCalculatedNote } from '../areas/payroll/ui/LocalTaxNotCalculatedNote';
import { importedPayrollDates } from '../areas/payroll/domain/payrollImportYears';
import { exposureCsvRows, scanHistoricExposure, type ExposureRecord } from '../lib/historicExposure';
import { scanWorkspaceHistoricExposure } from '../server/services/historicExposureService';
import { MemoryDb } from './helpers/commandTestUtils';
import type { Firestore } from '../server/db/firestore';

describe('UT-01: product exemption on a date', () => {
  test('Illinois groceries: reduced until 2025, exempt from 2026, unknown before the dated rows', () => {
    assert.equal(productIsExempt('IL', 'groceries'), true, 'today: exempt');
    assert.equal(productIsExempt('IL', 'groceries', '2026-03-01'), true);
    assert.equal(productIsExempt('IL', 'groceries', '2024-05-01'), false, '1% reduced rate then, not exempt');
    assert.equal(productIsExempt('IL', 'groceries', '2020-01-01'), false, 'no row covers it: unknown is never exempt');
  });
});

describe('PY-01: payroll posting in the lender package', () => {
  const pack = (payrollPosting?: boolean) => buildLenderReadyPackage({
    workspace: { id: 'ws', name: 'Co', currency: 'USD', payrollPosting },
    period: { from: '2026-01-01', to: '2026-01-31' }, generatedAt: '2026-02-01T00:00:00',
    accounts: [], transactions: [], invoices: [], bills: [], auditLogs: [],
  }).files.find(f => f.name === '05-reconciliations-and-controls.csv')!.text;
  test('the controls schedule says whether pay runs post to the ledger', () => {
    assert.match(pack(true), /"Payroll Posting","Enabled"/);
    assert.match(pack(false), /"Payroll Posting","Disabled","Estimated pay runs are forecasts only and do not post; payroll imported from a provider still posts/);
    assert.match(pack(), /"Payroll Posting","Disabled"/);
  });
});

describe('Review #1062: what payroll leaves out', () => {
  afterEach(() => cleanup());
  test('a local tax the records cannot place is named, employee by employee; nothing when all are in', () => {
    const view = render(<LocalTaxNotCalculatedNote people={[
      { id: 'e1', name: 'Dana', notCalculated: ['Kings County: the county is not recorded for this employee, so no county tax is included'] },
      { id: 'e2', name: 'Lee', notCalculated: [] },
    ]} />);
    const note = screen.getByTestId('local-tax-not-calculated');
    assert.match(note.textContent ?? '', /Dana: Kings County/);
    assert.doesNotMatch(note.textContent ?? '', /Lee/);
    view.rerender(<LocalTaxNotCalculatedNote people={[{ id: 'e2', name: 'Lee' }]} />);
    assert.equal(screen.queryByTestId('local-tax-not-calculated'), null);
  });

  test('imported payroll years: live imports of the year only, the server\'s rule', () => {
    const entries = [
      { workspaceId: 'ws', date: '2026-03-31', status: 'completed', metadata: { type: 'payroll-import' } },
      { workspaceId: 'ws', date: '2026-01-31', status: 'completed', metadata: { type: 'payroll-import' } },
      { workspaceId: 'ws', date: '2026-01-31', status: 'completed', metadata: { type: 'payroll-import' } },
      { workspaceId: 'ws', date: '2026-02-28', status: 'void', metadata: { type: 'payroll-import' } },
      { workspaceId: 'ws', date: '2026-04-30', status: 'completed', reversalEventId: 'r1', metadata: { type: 'payroll-import' } },
      { workspaceId: 'ws', date: '2025-12-31', status: 'completed', metadata: { type: 'payroll-import' } },
      { workspaceId: 'other', date: '2026-05-31', status: 'completed', metadata: { type: 'payroll-import' } },
      { workspaceId: 'ws', date: '2026-06-30', status: 'completed', metadata: { type: 'payroll' } },
    ];
    assert.deepEqual(importedPayrollDates(entries, 2026, 'ws'), ['2026-01-31', '2026-03-31']);
    assert.deepEqual(importedPayrollDates(entries, 2024, 'ws'), []);
  });
});

describe('Historic exposure scan', () => {
  const entry = (id: string, createdAt: string | undefined, extra: Partial<ExposureRecord> = {}): ExposureRecord => ({
    id, date: '2026-05-01', createdAt, status: 'completed', type: 'journal', currency: 'USD', totalAmountCents: 10000, description: 'Office rent',
    lines: [{ accountId: 'rent', amountCents: 10000 }, { accountId: 'bank', amountCents: -10000 }], ...extra,
  });

  test('ID-01: identical entries seconds apart are a likely retry; an hour apart, or keyed by a bank row, are not', () => {
    const findings = scanHistoricExposure({ baseCurrency: 'USD', transactions: [
      entry('a', '2026-05-01T10:00:00.000Z'), entry('b', '2026-05-01T10:00:04.000Z'), entry('c', '2026-05-01T10:00:09.000Z'),
      entry('d', '2026-05-01T11:30:00.000Z'),
      entry('e', '2026-05-01T12:00:00.000Z', { description: 'Coffee', bankTransactionId: 'p1' }), entry('f', '2026-05-01T12:00:01.000Z', { description: 'Coffee', bankTransactionId: 'p2' }),
      entry('g', '2026-05-01T12:00:00.000Z', { description: 'Voided', status: 'void' }), entry('h', '2026-05-01T12:00:01.000Z', { description: 'Voided' }),
      entry('u1', undefined, { description: 'Old' }), entry('u2', undefined, { description: 'Old' }),
    ] }).filter(f => f.check === 'duplicate-posting');
    assert.deepEqual(findings.map(f => [f.severity, f.ids]), [['likely', ['a', 'b', 'c']], ['review', ['u1', 'u2']]]);
  });

  test('ID-01: payments with the same party, amount and allocations', () => {
    const pay = (id: string, createdAt: string, extra: Partial<ExposureRecord> = {}): ExposureRecord => ({ id, date: '2026-05-02', createdAt, status: 'posted', direction: 'received', contactId: 'c1', method: 'bank_transfer', amountCents: 5000, currency: 'USD', allocations: [{ documentId: 'inv1', amountCents: 5000 }], ...extra });
    const findings = scanHistoricExposure({ baseCurrency: 'USD', payments: [pay('p1', '2026-05-02T09:00:00Z'), pay('p2', '2026-05-02T09:00:02Z'), pay('p3', '2026-05-02T09:00:03Z', { allocations: [{ documentId: 'inv2', amountCents: 5000 }] })] });
    assert.deepEqual(findings.map(f => [f.check, f.collection, f.ids]), [['duplicate-posting', 'payments', ['p1', 'p2']]]);
  });

  test('CL-01: foreign entries with no rate, a 1:1 rate, or 1:1 lines under another rate', () => {
    const findings = scanHistoricExposure({ baseCurrency: 'USD', transactions: [
      entry('norate', '2026-05-01T10:00:00Z', { currency: 'EUR', exchangeRate: undefined, description: 'n' }),
      entry('one', '2026-05-01T10:00:00Z', { currency: 'EUR', exchangeRate: 1, description: 'o' }),
      entry('lines', '2026-05-01T10:00:00Z', { currency: 'JPY', exchangeRate: 0.0067, description: 'l', lines: [{ accountId: 'x', amountCents: 1000000, exchangeRate: 1 }, { accountId: 'y', amountCents: -1000000 }] }),
      entry('settled', '2026-05-01T10:00:00Z', { currency: 'JPY', exchangeRate: 0.0067, description: 's', lines: [{ accountId: 'x', amountCents: 1000000, exchangeRate: 1, baseAmountCents: 6700 }, { accountId: 'y', amountCents: -1000000 }] }),
      entry('fine', '2026-05-01T10:00:00Z', { currency: 'EUR', exchangeRate: 1.08, description: 'f' }),
      entry('home', '2026-05-01T10:00:00Z', { description: 'h' }),
    ], payments: [{ id: 'pay', date: '2026-05-01', status: 'posted', currency: 'GBP', amountCents: 100 }] }).filter(f => f.check === 'fx-rate-one');
    assert.deepEqual(findings.map(f => [f.severity, f.ids[0]]), [['likely', 'lines'], ['likely', 'norate'], ['likely', 'pay'], ['review', 'one']]);
  });

  test('MU-01: yen and dinar records are listed, a multiple of 100 yen as the stronger signal; --before leaves later records out', () => {
    const findings = scanHistoricExposure({ baseCurrency: 'JPY', before: '2026-11-22',
      transactions: [entry('y100', '2026-05-01T00:00:00Z', { currency: 'JPY', totalAmountCents: 500000, description: 'a' }), entry('y7', '2026-05-01T00:00:00Z', { currency: 'JPY', totalAmountCents: 1234, description: 'b' }),
        entry('late', '2026-11-23T00:00:00Z', { currency: 'JPY', totalAmountCents: 500000, description: 'c' })],
      bankLines: [{ id: 'bl', date: '2026-05-03', createdAt: '2026-05-03T00:00:00Z', amountCents: 300 }],
      invoices: [{ id: 'kwd', date: '2026-05-04', currency: 'KWD', amountCents: 125, status: 'sent' }, { id: 'usd', date: '2026-05-04', currency: 'USD', amountCents: 125, status: 'sent' }],
    }).filter(f => f.check === 'minor-units');
    assert.deepEqual(findings.map(f => [f.severity, f.collection, f.ids[0]]), [['likely', 'transactions', 'y100'], ['likely', 'bankLines', 'bl'], ['review', 'transactions', 'y7'], ['review', 'invoices', 'kwd']]);
    assert.match(findings.find(f => f.ids[0] === 'kwd')!.detail, /10× too small/);
    assert.deepEqual(exposureCsvRows(findings)[0].slice(0, 4), ['minor-units', 'likely', 'transactions', 'y100']);
  });

  test('the service reads one workspace and writes nothing', async () => {
    const db = new MemoryDb();
    db.seed('workspaces/ws', { name: 'Co', currency: 'USD' });
    db.seed('transactions/a', { ...entry('a', '2026-05-01T10:00:00Z'), workspaceId: 'ws' });
    db.seed('transactions/b', { ...entry('b', '2026-05-01T10:00:03Z'), workspaceId: 'ws' });
    db.seed('transactions/z', { ...entry('z', '2026-05-01T10:00:03Z'), workspaceId: 'other' });
    const result = await scanWorkspaceHistoricExposure(db as unknown as Firestore, { workspaceId: 'ws' });
    assert.equal(result.scanned.transactions, 2);
    assert.deepEqual(result.findings.map(f => f.ids), [['a', 'b']]);
    assert.equal(db.directWriteCount, 0);
    await assert.rejects(scanWorkspaceHistoricExposure(db as unknown as Firestore, { workspaceId: 'missing' }), /not found/);
  });
});

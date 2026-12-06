/**
 * E-34: SAF-T-like General Ledger XML export (`src/lib/saftLedgerExport.ts` + `SaftLedgerExport.tsx`).
 *
 * Hand-worked multi-currency figures:
 *  1. USD (2 decimals):
 *     - Opening entry (2026-10-15, before SelectionStartDate 2026-11-01):
 *       Dr Checking (a1) $500.00 (50_000c) / Cr Equity (a3) $500.00 (50_000c)
 *       -> a1 OpeningDebitBalance = "500.00", a3 OpeningCreditBalance = "500.00".
 *     - Period entry 1 (2026-11-05): Invoice sale to Acme & Co
 *       Dr Checking (a1) $1,250.50 (125_050c) / Cr Revenue (a4) $1,250.50 (125_050c)
 *     - Period entry 2 (2026-11-12): Vendor supply bill from Bolt <Hardware>
 *       Dr Expense (a5) $320.25 (32_025c) / Cr Checking (a1) $320.25 (32_025c)
 *     - Period totals: NumberOfEntries = 2, TotalDebit = TotalCredit = 125_050 + 32_025 = 157_075c = "1570.75".
 *     - Closing Checking (a1): 50_000 + 125_050 - 32_025 = 143_025c -> ClosingDebitBalance = "1430.25".
 *  2. JPY (0 decimals):
 *     - Entry (2026-11-10): Dr Bank ¥185,000 (185_000 yen) / Cr Revenue ¥185,000 (185_000 yen)
 *       -> formatted as "185000" (NO ".00" decimal point!). Schema validator rejects "185000.00" for JPY.
 *  3. KWD (3 decimals):
 *     - Entry (2026-11-10): Dr Bank KWD 45.750 (45_750 fils) / Cr Revenue KWD 45.750 (45_750 fils)
 *       -> formatted as "45.750" (exact 3 decimals).
 */
import './helpers/dom';
import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { buildSaftLedgerExport, SAFT_NAMESPACE, validateSaftLedgerXml } from '../lib/saftLedgerExport';
import SaftLedgerExport from '../components/platform/settings/SaftLedgerExport';
import { useAuthStore } from '../stores/useAuthStore';
import { setComponentWorkspace } from './helpers/componentFixtures';
import type { ChartAccount, Customer, Transaction, Vendor } from '../types';

const originalFetch = globalThis.fetch;
const initialAuth = useAuthStore.getState();
const savedCreateObjectURL = URL.createObjectURL;
const savedRevokeObjectURL = URL.revokeObjectURL;

afterEach(() => {
  cleanup();
  useAuthStore.setState(initialAuth, true);
  globalThis.fetch = originalFetch;
  URL.createObjectURL = savedCreateObjectURL;
  URL.revokeObjectURL = savedRevokeObjectURL;
});

describe('E-34: buildSaftLedgerExport + validateSaftLedgerXml (USD, JPY, KWD worked figures)', () => {
  it('exports USD books with exact opening/closing balances, XML-escaped parties, and passes schema validation', () => {
    const accounts: ChartAccount[] = [
      { id: 'a1', uid: 'u', workspaceId: 'ws-usd', code: '1010', name: 'Checking', type: 'asset', balanceCents: 0 },
      { id: 'a3', uid: 'u', workspaceId: 'ws-usd', code: '3010', name: 'Owner Equity', type: 'equity', balanceCents: 0 },
      { id: 'a4', uid: 'u', workspaceId: 'ws-usd', code: '4010', name: 'Sales Revenue', type: 'revenue', balanceCents: 0 },
      { id: 'a5', uid: 'u', workspaceId: 'ws-usd', code: '5010', name: 'Supplies & Tools', type: 'expense', balanceCents: 0 },
    ];
    const customers: Customer[] = [
      { id: 'c1', uid: 'u', workspaceId: 'ws-usd', name: 'Acme & Co "North"', metadata: { taxId: 'US-99-1234567' } },
    ];
    const vendors: Vendor[] = [
      { id: 'v1', uid: 'u', workspaceId: 'ws-usd', name: 'Bolt <Hardware> Ltd', category: 'Hardware', metadata: { taxId: 'US-88-7654321' } },
    ];
    const transactions: Transaction[] = [
      {
        id: 'tx-open',
        uid: 'u',
        workspaceId: 'ws-usd',
        date: '2026-10-15',
        description: 'Opening capital',
        status: 'completed',
        type: 'journal',
        currency: 'USD',
        totalAmountCents: 50_000,
        lines: [
          { accountId: 'a1', amountCents: 50_000, debitCents: 50_000 },
          { accountId: 'a3', amountCents: -50_000, creditCents: 50_000 },
        ],
      },
      {
        id: 'tx-sale',
        uid: 'u',
        workspaceId: 'ws-usd',
        date: '2026-11-05',
        description: 'Sale to Acme & Co',
        metadata: { customerId: 'c1' },
        status: 'completed',
        type: 'income',
        currency: 'USD',
        totalAmountCents: 125_050,
        lines: [
          { accountId: 'a1', amountCents: 125_050, debitCents: 125_050 },
          { accountId: 'a4', amountCents: -125_050, creditCents: 125_050 },
        ],
      },
      {
        id: 'tx-bill',
        uid: 'u',
        workspaceId: 'ws-usd',
        date: '2026-11-12',
        description: 'Supplies from Bolt <Hardware>',
        metadata: { vendorId: 'v1' },
        status: 'completed',
        type: 'expense',
        currency: 'USD',
        totalAmountCents: 32_025,
        lines: [
          { accountId: 'a5', amountCents: 32_025, debitCents: 32_025 },
          { accountId: 'a1', amountCents: -32_025, creditCents: 32_025 },
        ],
      },
      {
        id: 'tx-draft',
        uid: 'u',
        workspaceId: 'ws-usd',
        date: '2026-11-15',
        description: 'Unposted draft',
        status: 'draft',
        type: 'journal',
        currency: 'USD',
        totalAmountCents: 99_900,
        lines: [
          { accountId: 'a1', amountCents: 99_900, debitCents: 99_900 },
          { accountId: 'a4', amountCents: -99_900, creditCents: 99_900 },
        ],
      },
    ];

    const out = buildSaftLedgerExport({
      workspace: { id: 'ws-usd', name: 'Demo & Sons LLC', currency: 'USD', taxId: '12-3456789', country: 'US' },
      accounts,
      customers,
      vendors,
      transactions,
      fromDate: '2026-11-01',
      toDate: '2026-11-30',
      createdDate: '2026-12-04',
    });

    assert.equal(out.currency, 'USD');
    assert.deepEqual(out.counts, { accounts: 4, customers: 1, suppliers: 1, entries: 2, lines: 4 });
    assert.equal(out.totals.totalDebitMinor, 157_075);
    assert.equal(out.totals.totalCreditMinor, 157_075);
    assert.equal(out.totals.totalDebitFormatted, '1570.75');
    assert.equal(out.totals.totalCreditFormatted, '1570.75');
    assert.equal(out.skipped.length, 1);
    assert.equal(out.skipped[0].id, 'tx-draft');

    // Verify exact opening & closing balances in XML
    assert.match(out.xml, new RegExp(`xmlns="${SAFT_NAMESPACE}"`));
    assert.ok(out.xml.includes('<AccountID>a1</AccountID>'));
    assert.ok(out.xml.includes('<OpeningDebitBalance>500.00</OpeningDebitBalance>'));
    assert.ok(out.xml.includes('<ClosingDebitBalance>1430.25</ClosingDebitBalance>'));
    assert.ok(out.xml.includes('<CompanyName>Acme &amp; Co &quot;North&quot;</CompanyName>'));
    assert.ok(out.xml.includes('<CompanyName>Bolt &lt;Hardware&gt; Ltd</CompanyName>'));
    assert.deepEqual(validateSaftLedgerXml(out.xml), { valid: true, errors: [] });
  });

  it('formats JPY (0 decimals: 185000) and KWD (3 decimals: 45.750) without hardcoded 2-decimal assumptions', () => {
    const jpy = buildSaftLedgerExport({
      workspace: { id: 'ws-jpy', name: '株式会社東京サンプル', currency: 'JPY', country: 'JP' },
      accounts: [
        { id: 'bank', uid: 'u', workspaceId: 'ws-jpy', code: '1010', name: '普通預金', type: 'asset', balanceCents: 0 },
        { id: 'rev', uid: 'u', workspaceId: 'ws-jpy', code: '4010', name: '売上高', type: 'revenue', balanceCents: 0 },
      ],
      transactions: [{
        id: 'tx-jpy-1',
        uid: 'u',
        workspaceId: 'ws-jpy',
        date: '2026-11-10',
        description: '国内売上',
        status: 'completed',
        type: 'journal',
        currency: 'JPY',
        totalAmountCents: 185_000,
        lines: [
          { accountId: 'bank', amountCents: 185_000 },
          { accountId: 'rev', amountCents: -185_000 },
        ],
      }],
    });
    assert.equal(jpy.totals.totalDebitFormatted, '185000');
    assert.ok(jpy.xml.includes('<TotalDebit>185000</TotalDebit>'));
    assert.ok(!jpy.xml.includes('185000.00'), 'JPY must never have .00');
    assert.deepEqual(validateSaftLedgerXml(jpy.xml), { valid: true, errors: [] });

    // Schema validator rejects a 2-decimal amount inside a JPY SAF-T file
    const brokenJpy = jpy.xml.replace('<TotalDebit>185000</TotalDebit>', '<TotalDebit>185000.00</TotalDebit>');
    assert.equal(validateSaftLedgerXml(brokenJpy).valid, false);

    const kwd = buildSaftLedgerExport({
      workspace: { id: 'ws-kwd', name: 'Kuwait Gulf Co', currency: 'KWD', country: 'KW' },
      accounts: [
        { id: 'bank', uid: 'u', workspaceId: 'ws-kwd', code: '1010', name: 'KWD Bank', type: 'asset', balanceCents: 0 },
        { id: 'rev', uid: 'u', workspaceId: 'ws-kwd', code: '4010', name: 'Sales', type: 'revenue', balanceCents: 0 },
      ],
      transactions: [{
        id: 'tx-kwd-1',
        uid: 'u',
        workspaceId: 'ws-kwd',
        date: '2026-11-10',
        description: 'KWD invoice',
        status: 'completed',
        type: 'journal',
        currency: 'KWD',
        totalAmountCents: 45_750,
        lines: [
          { accountId: 'bank', amountCents: 45_750 },
          { accountId: 'rev', amountCents: -45_750 },
        ],
      }],
    });
    assert.equal(kwd.totals.totalDebitFormatted, '45.750');
    assert.ok(kwd.xml.includes('<TotalDebit>45.750</TotalDebit>'));
    assert.ok(kwd.xml.includes('<ClosingDebitBalance>45.750</ClosingDebitBalance>'));
    assert.deepEqual(validateSaftLedgerXml(kwd.xml), { valid: true, errors: [] });
  });

  it('refuses missing currency or unbalanced entries and catches tampered totals / broken AccountID references', () => {
    assert.throws(
      () => buildSaftLedgerExport({ workspace: { id: 'ws-none' } }),
      /Workspace currency is required/i,
    );
    assert.throws(
      () => buildSaftLedgerExport({ workspace: { id: 'ws-no-country', currency: 'ILS' } }),
      /Workspace country is required/i,
    );
    assert.throws(
      () => buildSaftLedgerExport({
        workspace: { id: 'ws-bad', currency: 'ILS', country: 'IL' },
        accounts: [
          { id: 'a1', uid: 'u', workspaceId: 'ws-bad', code: '1010', name: 'Bank', type: 'asset', balanceCents: 0 },
          { id: 'a2', uid: 'u', workspaceId: 'ws-bad', code: '4010', name: 'Sales', type: 'revenue', balanceCents: 0 },
        ],
        transactions: [{
          id: 'tx-unbal',
          uid: 'u',
          workspaceId: 'ws-bad',
          date: '2026-11-10',
          description: 'Broken',
          status: 'completed',
          type: 'journal',
          currency: 'ILS',
          totalAmountCents: 10_000,
          lines: [
            { accountId: 'a1', amountCents: 10_000, debitCents: 10_000 },
            { accountId: 'a2', amountCents: -9_500, creditCents: 9_500 },
          ],
        }],
      }),
      /out of balance/i,
    );

    const good = buildSaftLedgerExport({
      workspace: { id: 'ws-ils', name: 'Tel Aviv Tech Ltd', currency: 'ILS', country: 'IL' },
      accounts: [
        { id: 'a1', uid: 'u', workspaceId: 'ws-ils', code: '1010', name: 'עו"ש', type: 'asset', balanceCents: 0 },
        { id: 'a2', uid: 'u', workspaceId: 'ws-ils', code: '4010', name: 'הכנסות', type: 'revenue', balanceCents: 0 },
      ],
      transactions: [{
        id: 'tx-1',
        uid: 'u',
        workspaceId: 'ws-ils',
        date: '2026-11-10',
        description: 'מכירה',
        status: 'completed',
        type: 'journal',
        currency: 'ILS',
        totalAmountCents: 50_000,
        lines: [
          { accountId: 'a1', amountCents: 50_000 },
          { accountId: 'a2', amountCents: -50_000 },
        ],
      }],
    });

    const tamperedTotal = validateSaftLedgerXml(good.xml.replace('<TotalDebit>500.00</TotalDebit>', '<TotalDebit>600.00</TotalDebit>'));
    assert.equal(tamperedTotal.valid, false);
    assert.ok(tamperedTotal.errors.some(e => e.includes('TotalDebit')));

    const danglingAccount = validateSaftLedgerXml(good.xml.replace('          <AccountID>a1</AccountID>', '          <AccountID>ghost</AccountID>'));
    assert.equal(danglingAccount.valid, false);
    assert.ok(danglingAccount.errors.some(e => e.includes('unknown AccountID "ghost"')));
  });

  it('converts foreign-currency JPY entries to USD home-currency amounts (JPY 185,000 -> USD 1,258.00)', () => {
    const out = buildSaftLedgerExport({
      workspace: { id: 'ws-usd-fx', name: 'Global Studio Inc', currency: 'USD', country: 'US' },
      fromDate: '2026-11-01',
      toDate: '2026-11-30',
      accounts: [
        { id: 'exp-1', uid: 'u', workspaceId: 'ws-usd-fx', code: '6100', name: 'Subcontractors', type: 'expense', balanceCents: 0 },
        { id: 'ap-1', uid: 'u', workspaceId: 'ws-usd-fx', code: '2000', name: 'Accounts Payable', type: 'liability', balanceCents: 0 },
      ],
      transactions: [
        {
          id: 'tx-jpy-base',
          uid: 'u',
          workspaceId: 'ws-usd-fx',
          date: '2026-11-05',
          description: 'Stored baseAmountCents JPY bill',
          status: 'completed',
          type: 'journal',
          currency: 'JPY',
          exchangeRate: 0.0068,
          totalAmountCents: 125_800,
          lines: [
            { accountId: 'exp-1', amountCents: 185_000, baseAmountCents: 125_800 },
            { accountId: 'ap-1', amountCents: -185_000, baseAmountCents: -125_800 },
          ],
        },
        {
          id: 'tx-jpy-rate',
          uid: 'u',
          workspaceId: 'ws-usd-fx',
          date: '2026-11-12',
          description: 'Exchange-rate converted JPY bill',
          status: 'completed',
          type: 'journal',
          currency: 'JPY',
          exchangeRate: 0.0068,
          totalAmountCents: 125_800,
          lines: [
            { accountId: 'exp-1', amountCents: 185_000 },
            { accountId: 'ap-1', amountCents: -185_000 },
          ],
        },
      ],
    });

    assert.equal(validateSaftLedgerXml(out.xml).valid, true);
    assert.equal(out.totals.totalDebitFormatted, '2516.00');
    assert.equal(out.totals.totalCreditFormatted, '2516.00');
    assert.ok(out.xml.includes('<Amount>1258.00</Amount>'));
    assert.ok(!out.xml.includes('1850.00'));
  });
});

describe('E-34: SaftLedgerExport UI card on Backup & Export', () => {
  it('blocks viewers and downloads a schema-valid SAF-T XML file from the checksum-verified server backup for owners', async () => {
    setComponentWorkspace('viewer');
    render(<SaftLedgerExport />);
    assert.equal((screen.getByRole('button', { name: 'Download SAF-T ledger (.xml)' }) as HTMLButtonElement).disabled, true);
    cleanup();

    setComponentWorkspace('owner');
    const backupSource = {
      schemaVersion: 1,
      exportedAt: '2026-12-04T05:00:00.000Z',
      workspace: {
        id: 'component-workspace',
        name: 'Tokyo Export KK',
        currency: 'JPY',
        taxProfiles: { books: { place: { country: 'JP' } } },
      },
      transactions: [{
        id: 'tx-ui-1',
        uid: 'u',
        workspaceId: 'component-workspace',
        date: '2026-11-20',
        description: 'Export test entry',
        status: 'completed',
        type: 'journal',
        currency: 'JPY',
        totalAmountCents: 95_000,
        lines: [
          { accountId: 'a1', amountCents: 95_000 },
          { accountId: 'a2', amountCents: -95_000 },
        ],
      }],
      accounts: [
        { id: 'a1', uid: 'u', workspaceId: 'component-workspace', code: '1010', name: 'Bank JPY', type: 'asset', balanceCents: 0 },
        { id: 'a2', uid: 'u', workspaceId: 'component-workspace', code: '4010', name: 'Sales JPY', type: 'revenue', balanceCents: 0 },
      ],
      customers: [{ id: 'c1', uid: 'u', workspaceId: 'component-workspace', name: 'Osaka Buyer' }],
      vendors: [],
      metadata: { currency: 'JPY', counts: { transactions: 1, accounts: 2, customers: 1, vendors: 0 }, serverAuthoritative: true },
    };
    const signed = {
      ...backupSource,
      metadata: { ...backupSource.metadata, checksum: createHash('sha256').update(JSON.stringify(backupSource)).digest('hex') },
    };

    let downloadedBlob: Blob | null = null;
    URL.createObjectURL = ((b: Blob) => { downloadedBlob = b; return 'blob:saft-test'; }) as typeof URL.createObjectURL;
    URL.revokeObjectURL = (() => undefined) as typeof URL.revokeObjectURL;
    globalThis.fetch = (async () =>
      new Response(JSON.stringify(signed), { status: 200, headers: { 'Content-Type': 'application/json' } })
    ) as typeof fetch;

    render(<SaftLedgerExport />);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Download SAF-T ledger (.xml)' }));
    });
    await waitFor(() => assert.ok(downloadedBlob, 'SAF-T XML blob downloaded'));
    const xmlText = await downloadedBlob!.text();
    assert.ok(xmlText.includes('<DefaultCurrencyCode>JPY</DefaultCurrencyCode>'));
    assert.ok(xmlText.includes('<AuditFileCountry>JP</AuditFileCountry>'));
    assert.ok(xmlText.includes('<TotalDebit>95000</TotalDebit>'));
    assert.deepEqual(validateSaftLedgerXml(xmlText), { valid: true, errors: [] });
  });

  it('includes stored ChartAccount openingBalanceCents via openingDebitCents in opening and closing balances', () => {
    const out = buildSaftLedgerExport({
      workspace: { id: 'ws-openings', name: 'Openings Studio', currency: 'USD', country: 'US' },
      fromDate: '2026-11-01',
      toDate: '2026-11-30',
      accounts: [
        { id: 'bank-1', uid: 'u', workspaceId: 'ws-openings', code: '1010', name: 'Checking', type: 'asset', balanceCents: 50_000, openingBalanceCents: 50_000 },
        { id: 'eq-1', uid: 'u', workspaceId: 'ws-openings', code: '3010', name: 'Owner Equity', type: 'equity', balanceCents: 50_000, openingBalanceCents: 50_000 },
      ],
      transactions: [],
    });
    assert.deepEqual(validateSaftLedgerXml(out.xml), { valid: true, errors: [] });
    assert.match(
      out.xml,
      /<AccountID>bank-1<\/AccountID>[\s\S]*?<OpeningDebitBalance>500\.00<\/OpeningDebitBalance>[\s\S]*?<ClosingDebitBalance>500\.00<\/ClosingDebitBalance>/,
    );
    assert.match(
      out.xml,
      /<AccountID>eq-1<\/AccountID>[\s\S]*?<OpeningCreditBalance>500\.00<\/OpeningCreditBalance>[\s\S]*?<ClosingCreditBalance>500\.00<\/ClosingCreditBalance>/,
    );
  });
});

/** LB-14 (#1513): a receipt's amounts are read in its own currency, and never booked as if they were the books' money. */
import './helpers/dom';
import { afterEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { receiptInOwnUnits } from '../lib/receiptIngestion';
import { currencyDigits } from '../lib/currencyMinorUnits';
import { aiService } from '../services/aiService';
import { useLedgerStore } from '../stores/useLedgerStore';
import Vault from '../components/forensics/Vault';
import AskLoop from '../components/ledger/AskLoop';
import { setComponentWorkspace } from './helpers/componentFixtures';
import { makeChartAccount, makeTransaction } from './fixtures';

const originalFetch = globalThis.fetch, originalRead = aiService.parseReceipt;
afterEach(() => { cleanup(); globalThis.fetch = originalFetch; aiService.parseReceipt = originalRead; });

/** The reader's older field: major units x 100 whatever the currency (server/services/receiptOcr.ts `legacyCents`). */
const legacyCents = (minor: number, currency: string) => (minor * 100) / 10 ** currencyDigits(currency);

/** What the server answers for a receipt of `minor` minor units (aiBackendService `parse-receipt`). */
const answered = (minor: number, currency: string) => ({
  vendorName: 'Harbour Print', date: '2026-11-10', currency, totalAmountCents: legacyCents(minor, currency), taxAmountCents: 0,
  lines: [{ description: 'Paper', amountCents: legacyCents(minor, currency) }],
});

describe('receiptInOwnUnits', () => {
  for (const [currency, minor] of [['USD', 12_050], ['JPY', 1_000], ['KWD', 12_345]] as const) {
    test(`${currency}: the reader's answer comes back as the exact minor units`, () => {
      const receipt = receiptInOwnUnits(answered(minor, currency), 'EUR');
      assert.equal(receipt.currency, currency);
      assert.equal(receipt.totalAmountCents, minor);
      assert.equal(receipt.lines![0].amountCents, minor);
    });
  }
  test('a receipt that names no currency is in the books\' currency, and a discount keeps its sign', () => {
    const receipt = receiptInOwnUnits({ totalAmountCents: 100_000, roundingAdjustmentCents: -500 }, 'jpy');
    assert.deepEqual([receipt.currency, receipt.totalAmountCents, receipt.roundingAdjustmentCents], ['JPY', 1_000, -5]);
  });
});

describe('recording a scanned file from Documents', () => {
  async function scan(books: string, minor: number, currency: string) {
    const ws = setComponentWorkspace('owner', books);
    useLedgerStore.setState({ transactions: [], accounts: [
      makeChartAccount({ id: 'bank', name: 'Operating Bank', type: 'asset', category: 'Cash' }),
      makeChartAccount({ id: 'exp', name: 'Office Supplies', type: 'expense', category: 'Expenses' }),
    ] });
    const posted: Array<{ transaction: { totalAmountCents: number; currency: string } }> = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input), json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
      if (url === 'https://example.test/r.png') return new Response(new Blob(['x'], { type: 'image/png' }), { status: 200 });
      if (url.includes('/rest/v1/documents')) return json([{ id: 'doc1', updated_at: '2026-11-10T09:00:00.000Z', data: { workspaceId: ws.id, uid: 'test-user', name: 'r.png', fileUrl: 'https://example.test/r.png', mimeType: 'image/png', sizeBytes: 9, createdAt: '2026-11-10T09:00:00.000Z' } }]);
      if (url.includes('/api/v1/transactions') && init?.method === 'POST') { posted.push(JSON.parse(String(init.body))); return json({ status: 'ok' }); }
      if (url.includes('document.save')) return json({ status: 'ok', command: 'document.save', data: { id: 'doc1', created: false } });
      return json(null);
    }) as typeof fetch;
    aiService.parseReceipt = (async () => answered(minor, currency)) as unknown as typeof aiService.parseReceipt;
    render(<Vault />);
    const press = async (name: string | RegExp) => {
      const button = await screen.findByRole('button', { name }, { timeout: 5000 });
      await act(async () => { fireEvent.click(button); });
    };
    await press('Open r.png');
    await press(/Deep OCR Scan/);
    await press('Inject & Sync Ledger');
    return posted;
  }

  test('a 1,000 yen receipt in yen books posts 1,000 yen, not 100,000', async () => {
    const posted = await scan('JPY', 1_000, 'JPY');
    await waitFor(() => assert.equal(posted.length, 1));
    assert.deepEqual([posted[0].transaction.totalAmountCents, posted[0].transaction.currency], [1_000, 'JPY']);
  });

  test('a euro receipt in dollar books is not posted as dollars, and the screen says what to do', async () => {
    const posted = await scan('USD', 5_000, 'EUR');
    assert.ok(screen.getByText(/This receipt is in EUR and the amount here is kept in USD/));
    assert.ok(screen.getByText(/€50\.00/), 'the total is shown in euros');
    assert.equal(posted.length, 0);
  });
});

// a stored total is in the books' currency for most entries (#654) and in the entry's own for older ones
for (const [kind, totalAmountCents] of [['the books\' currency', 11_000], ['its own currency', 10_000]] as const) {
  test(`a 100.00 euro entry whose total is stored in ${kind} is shown as 110.00 dollars`, () => {
    const ws = setComponentWorkspace('owner', 'USD');
    useLedgerStore.setState({ accounts: [], transactions: [makeTransaction({ id: 'eur', workspaceId: ws.id, description: 'Harbour Print', totalAmountCents, currency: 'EUR', exchangeRate: 1.1, status: 'pending',
      lines: [{ accountId: 'uncategorized', amountCents: 10_000 }, { accountId: 'bank', amountCents: -10_000 }] } as never)] });
    render(<AskLoop />);
    assert.match(document.body.textContent || '', /\$110\.00/);
  });
}

/**
 * Mixed valid / missing-FX browser tests for EC Sales List and Intrastat report views:
 * never export an apparently complete statutory CSV while foreign-currency documents are omitted.
 */
import './helpers/dom';
import { afterEach, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import EcSalesListReportView from '../components/reporting/EcSalesListReportView';
import IntrastatReportView from '../components/reporting/IntrastatReportView';
import { buildEcSalesList, buildIntrastat, type EuReportItem, type EuReportParty } from '../areas/tax/domain/tax/euTradeReports';
import { setComponentWorkspace } from './helpers/componentFixtures';

const customers: EuReportParty[] = [
  { id: 'fr', name: 'Atelier Lyon', metadata: { taxPlace: { country: 'FR' }, vatNumber: 'FR40303265045' } },
];
const items: EuReportItem[] = [
  { id: 'laptop', name: 'Laptop', metadata: { trade: { commodityCode: '84713000', netMassGrams: 1500 } } },
];

describe('EU trade report views block CSV export when FX omissions exist', () => {
  const origFetch = globalThis.fetch;
  const origCreateObjectURL = URL.createObjectURL;
  const origRevokeObjectURL = URL.revokeObjectURL;
  let downloads = 0;

  beforeEach(() => {
    setComponentWorkspace('owner', 'EUR');
    downloads = 0;
    URL.createObjectURL = () => { downloads += 1; return 'blob:test'; };
    URL.revokeObjectURL = () => {};
  });

  afterEach(() => {
    cleanup();
    globalThis.fetch = origFetch;
    URL.createObjectURL = origCreateObjectURL;
    URL.revokeObjectURL = origRevokeObjectURL;
  });

  test('EcSalesListReportView disables Export CSV on mixed valid/missing-FX results and re-enables when clean', async () => {
    const mixed = buildEcSalesList({
      startDate: '2026-07-01', endDate: '2026-09-30', booksCountry: 'DE', booksCurrency: 'EUR',
      customers, items,
      invoices: [
        { id: 'inv-eur', number: 'INV-EUR-1', customerId: 'fr', status: 'sent', date: '2026-08-10', currency: 'EUR', taxTreatment: 'reverse_charge', amountCents: 10000, items: [{ itemId: 'laptop', amountCents: 10000, quantity: 1 }] },
        { id: 'inv-usd', number: 'INV-USD-MISSING', customerId: 'fr', status: 'sent', date: '2026-08-11', currency: 'USD', taxTreatment: 'reverse_charge', amountCents: 5000, items: [{ itemId: 'laptop', amountCents: 5000, quantity: 1 }] },
      ],
      creditNotes: [],
    });
    assert.equal(mixed.status, 'ok');
    if (mixed.status !== 'ok') return;
    assert.equal(mixed.rows.length, 1);
    assert.equal(mixed.missingExchangeRate.length, 1);

    globalThis.fetch = (async () => Response.json({ status: 'success', report: mixed })) as typeof fetch;
    render(<EcSalesListReportView />);
    await waitFor(() => assert.ok(screen.getByText('Atelier Lyon')));
    assert.ok(screen.getByText('INV-USD-MISSING'));
    assert.match(screen.getByRole('alert').textContent || '', /CSV export is disabled/i);
    const exportBtn = screen.getByRole('button', { name: 'Export CSV' }) as HTMLButtonElement;
    assert.equal(exportBtn.disabled, true);
    fireEvent.click(exportBtn);
    assert.equal(downloads, 0);

    cleanup();
    const clean = buildEcSalesList({
      startDate: '2026-07-01', endDate: '2026-09-30', booksCountry: 'DE', booksCurrency: 'EUR',
      customers, items,
      invoices: [
        { id: 'inv-eur', number: 'INV-EUR-1', customerId: 'fr', status: 'sent', date: '2026-08-10', currency: 'EUR', taxTreatment: 'reverse_charge', amountCents: 10000, items: [{ itemId: 'laptop', amountCents: 10000, quantity: 1 }] },
      ],
      creditNotes: [],
    });
    globalThis.fetch = (async () => Response.json({ status: 'success', report: clean })) as typeof fetch;
    render(<EcSalesListReportView />);
    await waitFor(() => assert.ok(screen.getByText('Atelier Lyon')));
    const cleanBtn = screen.getByRole('button', { name: 'Export CSV' }) as HTMLButtonElement;
    assert.equal(cleanBtn.disabled, false);
    fireEvent.click(cleanBtn);
    assert.equal(downloads, 1);
  });

  test('IntrastatReportView disables Export CSV on mixed valid/missing-FX results and re-enables when clean', async () => {
    const mixed = buildIntrastat({
      startDate: '2026-08-01', endDate: '2026-08-31', booksCountry: 'DE', booksCurrency: 'EUR',
      customers, vendors: [], items,
      invoices: [
        { id: 'inv-eur', number: 'INV-EUR-1', customerId: 'fr', status: 'sent', date: '2026-08-10', currency: 'EUR', taxTreatment: 'reverse_charge', amountCents: 10000, items: [{ itemId: 'laptop', amountCents: 10000, quantity: 2 }] },
        { id: 'inv-usd', number: 'INV-USD-MISSING', customerId: 'fr', status: 'sent', date: '2026-08-12', currency: 'USD', taxTreatment: 'reverse_charge', amountCents: 5000, items: [{ itemId: 'laptop', amountCents: 5000, quantity: 1 }] },
      ],
      bills: [],
    });
    assert.equal(mixed.status, 'ok');
    if (mixed.status !== 'ok') return;
    assert.equal(mixed.rows.length, 1);
    assert.equal(mixed.missingExchangeRate.length, 1);

    globalThis.fetch = (async () => Response.json({ status: 'success', report: mixed })) as typeof fetch;
    render(<IntrastatReportView />);
    await waitFor(() => assert.ok(screen.getByText('84713000')));
    assert.ok(screen.getByText('INV-USD-MISSING'));
    assert.match(screen.getByRole('alert').textContent || '', /CSV export is disabled/i);
    const exportBtn = screen.getByRole('button', { name: 'Export CSV' }) as HTMLButtonElement;
    assert.equal(exportBtn.disabled, true);
    fireEvent.click(exportBtn);
    assert.equal(downloads, 0);

    cleanup();
    const clean = buildIntrastat({
      startDate: '2026-08-01', endDate: '2026-08-31', booksCountry: 'DE', booksCurrency: 'EUR',
      customers, vendors: [], items,
      invoices: [
        { id: 'inv-eur', number: 'INV-EUR-1', customerId: 'fr', status: 'sent', date: '2026-08-10', currency: 'EUR', taxTreatment: 'reverse_charge', amountCents: 10000, items: [{ itemId: 'laptop', amountCents: 10000, quantity: 2 }] },
      ],
      bills: [],
    });
    globalThis.fetch = (async () => Response.json({ status: 'success', report: clean })) as typeof fetch;
    render(<IntrastatReportView />);
    await waitFor(() => assert.ok(screen.getByText('84713000')));
    const cleanBtn = screen.getByRole('button', { name: 'Export CSV' }) as HTMLButtonElement;
    assert.equal(cleanBtn.disabled, false);
    fireEvent.click(cleanBtn);
    assert.equal(downloads, 1);
  });
});

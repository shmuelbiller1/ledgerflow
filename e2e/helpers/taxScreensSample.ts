import type { Page } from '@playwright/test';
import type { Bill, ChartAccount, Customer, Invoice, Transaction, Vendor, Workspace } from '../../src/types';
import { installSmallSample } from './sampleFixture';

/**
 * D-39: fixed books for the tax screens — an Israeli VAT registration and one invoice and one bill in
 * September 2026, saved the way the forms save them today (`taxVersion: 2`: `amountCents` is the total
 * owed, tax included). Hand-worked return for September 2026:
 *   sales   ₪1,000.00 + VAT 18% ₪180.00 = ₪1,180.00 invoiced
 *   purchases ₪1,200.00 + VAT 18% ₪216.00 = ₪1,416.00 billed
 *   box 1 tax on sales ₪180.00 · box 4 reclaimable ₪216.00 · box 5 net 180.00 − 216.00 = −₪36.00 (to reclaim)
 *   box 6 sales excluding tax ₪1,000.00 · box 7 purchases excluding tax ₪1,200.00
 */
export const taxSample = {
  vatNumber: '514000001',
  from: '2026-09-01',
  to: '2026-09-30',
};

const books = { workspaceId: 'guest', uid: 'owner-sample' };
const currency = 'ILS';
const account = (id: string, code: string, name: string, type: ChartAccount['type'], category: string): ChartAccount => (
  { ...books, id, code, name, type, category, balanceCents: 0 }
);
const bank = account('tx-bank', '1010', 'Bank', 'asset', 'Cash');
const ar = account('tx-ar', '1200', 'Accounts receivable', 'asset', 'Receivables');
const ap = account('tx-ap', '2000', 'Accounts payable', 'liability', 'Payables');
const outputVat = account('tx-output-vat', '2100', 'VAT on sales', 'liability', 'Tax');
const inputVat = account('tx-input-vat', '1300', 'VAT on purchases', 'asset', 'Tax');
const equity = account('tx-equity', '3000', 'Opening equity', 'equity', 'Equity');
const revenue = account('tx-sales', '4000', 'Design services', 'income', 'Sales');
const expense = account('tx-expense', '5000', 'Hosting', 'expense', 'Operations');

const customer: Customer = { ...books, id: 'tx-customer', name: 'North Studio', balanceCents: 118_000 };
const vendor: Vendor = { ...books, id: 'tx-vendor', name: 'Cloud Hosting Ltd', category: 'Operations', balanceCents: 141_600 };
const date = '2026-09-17';
const invoice: Invoice = {
  ...books, id: 'tx-invoice', number: 'INV-3001', customerId: customer.id, customerName: customer.name, status: 'sent', date,
  dueDate: '2026-10-17', amountCents: 118_000, taxAmountCents: 18_000, taxRate: 0.18, taxVersion: 2, currency, posted: true,
} as Invoice;
const bill: Bill = {
  ...books, id: 'tx-bill', number: 'BILL-3001', vendorId: vendor.id, vendorName: vendor.name, status: 'unpaid', date,
  dueDate: '2026-10-18', amountCents: 141_600, taxAmountCents: 21_600, taxRate: 0.18, taxVersion: 2, currency, posted: true,
} as Bill;
const workspace: Workspace = {
  id: books.workspaceId, uid: books.uid, name: 'North Books', businessType: 'custom', createdAt: '2026-09-01T12:00:00Z', currency,
  taxProfiles: { books: { name: 'North Books', basis: 'accrual', place: { country: 'IL' }, registrations: [
    { kind: 'vat', number: taxSample.vatNumber, place: { country: 'IL' }, filing: 'monthly', validFrom: '2026-01-01' },
  ] } },
};
const line = (target: ChartAccount, amountCents: number) => ({ accountId: target.id, accountName: target.name, amountCents });
const journal = { ...books, currency, exchangeRate: 1, status: 'completed', type: 'journal', posted: true, createdAt: '2026-09-17T12:00:00Z' } as const;
const transactions: Transaction[] = [
  { ...journal, id: 'tx-opening', date: taxSample.from, description: 'Opening deposit', totalAmountCents: 500_000, lines: [line(bank, 500_000), line(equity, -500_000)] },
  { ...journal, id: 'tx-invoice-entry', date, description: invoice.number, totalAmountCents: 118_000, lines: [line(ar, 118_000), line(revenue, -100_000), line(outputVat, -18_000)] },
  { ...journal, id: 'tx-bill-entry', date, description: bill.number, totalAmountCents: 141_600, lines: [line(expense, 120_000), line(inputVat, 21_600), line(ap, -141_600)] },
];
const rows = (records: readonly { id: string }[]) => Object.fromEntries(records.map(record => [record.id, record]));

/** The tax-screen books through the real browser-local guest transport (no API or report mocks). */
export async function installTaxScreensSample(page: Page) {
  await installSmallSample(page, false, {
    workspaces: rows([workspace]),
    chartAccounts: rows([bank, ar, ap, outputVat, inputVat, equity, revenue, expense]),
    transactions: rows(transactions),
    customers: rows([customer]), vendors: rows([vendor]), invoices: rows([invoice]), bills: rows([bill]),
  });
}

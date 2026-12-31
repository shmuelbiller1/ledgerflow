/**
 * Made-up books for guest mode, used by My pages and the sample picker. Everything is deterministic and stays in the
 * guest's browser; nothing here goes into a real workspace.
 */
import type { Bill, ChartAccount, Customer, DimensionNode, Invoice, Transaction, Vendor } from '../../../../types';
import { guestRows, guestSession, guestTableNames, SAMPLE_WORKSPACE_ID, writeGuestBatch, type GuestOperation } from '../../../../lib/db/guestDatabase';
import { publishGuestCompany } from '../../../../lib/guestCompany';
import { dayNumber, fromDayNumber, getLocalDateISO } from '../../../../lib/calendarDate';
import { fiveShopsBooks } from './fiveShops';
import { guestCrmSampleRows } from '../../../crm/public';

export type GuestSampleBook = 'simple' | 'five-shops' | 'complex' | 'empty';
export interface GuestSampleBookData {
  name: string;
  currency: string;
  tables: Record<string, Array<Record<string, unknown>>>;
  dimensions: Array<{ id: string; name: string; role: string }>;
}

const UID = 'owner-sample';

function account(id: string, code: string, name: string, type: string, subtype?: string): ChartAccount {
  return { id, uid: UID, workspaceId: SAMPLE_WORKSPACE_ID, code, name, type, subtype, balanceCents: 0, currency: 'USD' } as unknown as ChartAccount;
}

function tx(id: string, date: string, description: string, currency: string, lines: Array<{ accountId: string; amountCents: number; dimensions?: Record<string, string>; splitAllocations?: Array<{ dimensions: Record<string, string>; weight: number }>; description?: string }>, exchangeRate = 1, metadata?: Record<string, unknown>): Transaction {
  const total = lines.reduce((sum, line) => sum + (line.amountCents > 0 ? line.amountCents : 0), 0);
  return {
    id, uid: UID, workspaceId: SAMPLE_WORKSPACE_ID, date, description, status: 'posted', type: 'journal', currency,
    exchangeRate, totalAmountCents: total, ...(metadata ? { metadata } : {}),
    lines: lines.map((line, index) => ({
      id: `${id}-L${index + 1}`, accountId: line.accountId, amountCents: line.amountCents,
      baseAmountCents: Math.sign(line.amountCents) * Math.round(Math.abs(line.amountCents) * exchangeRate), debitCents: line.amountCents > 0 ? line.amountCents : 0,
      creditCents: line.amountCents < 0 ? -line.amountCents : 0,
      ...(line.dimensions ? { dimensions: line.dimensions } : {}),
      ...(line.splitAllocations ? { splitAllocations: line.splitAllocations } : {}),
      ...(line.description ? { description: line.description } : {}),
    })),
  } as unknown as Transaction;
}

/**
 * The payment record behind a sample entry that paid an invoice or a bill. Without it the customer's or vendor's page shows
 * nothing paid although the ledger and the document say otherwise. The amount, date and bank account come from the entry.
 * The document is marked as settled by that record, as posting a payment does, so no report counts the amount twice.
 */
function paymentRecords(
  transactions: Transaction[],
  paid: Array<[entryId: string, document: Invoice | Bill]>,
): Array<Record<string, unknown>> {
  return paid.map(([entryId, document], index) => {
    const entry = transactions.find(row => row.id === entryId)!;
    const bill = 'vendorId' in document;
    // the bank line: money out for a bill, in for an invoice
    const bank = entry.lines.find(line => (bill ? line.amountCents < 0 : line.amountCents > 0) && line.accountId.endsWith('-bank'))!;
    const amountCents = Math.abs(bank.amountCents);
    Object.assign(document, { settledByRecordsCents: amountCents });
    const id = `${entryId}-record`;
    // the payment record settles the document, not the entry itself: cash basis must not count both
    Object.assign(entry, { metadata: { ...(entry.metadata || {}), type: 'payment-posting', paymentId: id } });
    return {
      id, uid: UID, workspaceId: SAMPLE_WORKSPACE_ID, number: `PMT-${index + 1}`,
      direction: bill ? 'made' : 'received',
      contactId: bill ? document.vendorId : document.customerId,
      contactName: bill ? document.vendorName : document.customerName,
      date: entry.date, paymentDate: entry.date, amountCents, currency: entry.currency, exchangeRate: 1,
      method: 'bank_transfer', depositAccountId: bank.accountId, ledgerTransactionId: entry.id,
      allocations: [{ documentId: document.id, documentType: bill ? 'bill' : 'invoice', amountCents }],
      unappliedCents: 0, status: 'posted',
    };
  });
}

function simpleBook(today: string): GuestSampleBookData {
  const year = Number(today.slice(0, 4));
  const lastYear = year - 1;
  const dateOf = (y: number, month: number, day: number) => {
    const value = `${y}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    return value > today ? today : value;
  };
  const accounts = [
    account('simple-bank', '1000', 'Bank', 'asset', 'bank'),
    account('simple-equity', '3200', 'Opening balance equity', 'equity', 'equity'),
    account('simple-income', '4000', 'Consulting income', 'income', 'sales'),
    account('simple-expense', '5000', 'Office costs', 'expense', 'operating-expenses'),
  ];
  const transactions = [
    tx('simple-1', `${lastYear}-01-01`, 'Opening bank balance', 'USD', [
      { accountId: 'simple-bank', amountCents: 800_000 }, { accountId: 'simple-equity', amountCents: -800_000 },
    ]),
    tx('simple-2', `${lastYear}-02-12`, 'Client payment', 'USD', [
      { accountId: 'simple-bank', amountCents: 250_000 }, { accountId: 'simple-income', amountCents: -250_000 },
    ]),
    tx('simple-3', dateOf(year, 3, 18), 'Office costs', 'USD', [
      { accountId: 'simple-expense', amountCents: 45_000 }, { accountId: 'simple-bank', amountCents: -45_000 },
    ]),
    tx('simple-4', dateOf(year, 9, 9), 'Client payment', 'USD', [
      { accountId: 'simple-bank', amountCents: 180_000 }, { accountId: 'simple-income', amountCents: -180_000 },
    ]),
  ];
  const invoice = { id: 'simple-invoice', uid: UID, workspaceId: SAMPLE_WORKSPACE_ID, number: 'S-001', customerId: 'simple-customer', customerName: 'Sample Client', date: `${lastYear}-02-10`, dueDate: `${lastYear}-03-12`, status: 'paid', amountCents: 250_000, amountPaidCents: 250_000, currency: 'USD', items: [] } as unknown as Invoice;
  return {
    name: 'Simple sample business', currency: 'USD', dimensions: [],
    tables: {
      chartAccounts: accounts as unknown as Array<Record<string, unknown>>, transactions: transactions as unknown as Array<Record<string, unknown>>,
      customers: [{ id: 'simple-customer', uid: UID, workspaceId: SAMPLE_WORKSPACE_ID, name: 'Sample Client', status: 'active' }],
      vendors: [{ id: 'simple-vendor', uid: UID, workspaceId: SAMPLE_WORKSPACE_ID, name: 'Sample Supplier', status: 'active' }],
      invoices: [invoice as unknown as Record<string, unknown>],
      bills: [], payments: paymentRecords(transactions, [['simple-2', invoice]]), paymentAllocations: [], dimensionNodes: [], projects: [],
    },
  };
}

/** The five-shops book is the same made-up test data used by the five-shops page tests of part 2. */
function fiveShopsBook(today: string): GuestSampleBookData {
  const shops = fiveShopsBooks('USD', SAMPLE_WORKSPACE_ID, false, today);
  const mine = <T extends Record<string, unknown>>(row: T) => ({ ...row, uid: UID, workspaceId: SAMPLE_WORKSPACE_ID });
  return {
    name: 'Five shops sample business', currency: 'USD',
    dimensions: [{ id: 'location', name: 'Location', role: 'informational' }],
    tables: {
      chartAccounts: shops.accounts.map(account => mine(account as unknown as Record<string, unknown>)),
      transactions: shops.transactions.map(txRow => ({ ...mine(txRow as unknown as Record<string, unknown>), type: 'journal' })),
      dimensionNodes: shops.dimensionNodes.map(node => mine(node as unknown as Record<string, unknown>)),
      customers: [],
      vendors: shops.vendors.map(vendor => mine(vendor as unknown as Record<string, unknown>)),
      bills: shops.bills.map(bill => mine(bill as unknown as Record<string, unknown>)),
      invoices: [], payments: shops.payments.map(payment => mine(payment as unknown as Record<string, unknown>)), paymentAllocations: [], projects: [],
    },
  };
}

function complexBook(today: string): GuestSampleBookData {
  const year = Number(today.slice(0, 4));
  const lastYear = year - 1;
  const accounts = [
    account('cx-bank', '1000', 'Operating bank', 'asset', 'bank'),
    account('cx-bank-eur', '1010', 'Euro bank', 'asset', 'bank'),
    account('cx-ar', '1100', 'Accounts receivable', 'asset', 'accounts-receivable'),
    account('cx-income', '4000', 'Consulting income', 'income', 'sales'),
    account('cx-ap', '2100', 'Accounts payable', 'liability', 'accounts-payable'),
    account('cx-rent', '5100', 'Rent', 'expense', 'rent'),
    account('cx-costs', '5200', 'Project costs', 'expense', 'costs'),
    account('cx-wages', '5300', 'Wages', 'expense', 'wages'),
  ];
  const dimensionNodes: DimensionNode[] = [
    ...['north', 'south', 'east'].map(id => ({ id, dimensionId: 'region', description: `${id[0].toUpperCase()}${id.slice(1)} Region`, status: 'active' } as DimensionNode)),
    ...['sales', 'delivery', 'admin'].map(id => ({ id, dimensionId: 'department', description: `${id[0].toUpperCase()}${id.slice(1)}`, status: 'active' } as DimensionNode)),
    ...['alpha', 'beta', 'gamma'].map(id => ({ id, dimensionId: 'project', description: `Project ${id[0].toUpperCase()}${id.slice(1)}`, status: 'active' } as DimensionNode)),
  ];
  const regions = ['north', 'south', 'east'];
  const departments = ['sales', 'delivery', 'admin'];
  const projects = ['alpha', 'beta', 'gamma'];
  const transactions: Transaction[] = [];
  // Spread a fixed number of entries evenly across the whole window: last year from 1 January, and this year to today.
  const startDay = dayNumber(`${lastYear}-01-01`);
  const endDay = dayNumber(today);
  const totalDays = endDay - startDay + 1;
  const totalEntries = 5_200;
  for (let index = 0; index < totalEntries; index++) {
    const seq = index + 1;
    const dayOffset = Math.min(totalDays - 1, Math.floor((index * totalDays) / totalEntries));
    const date = fromDayNumber(startDay + dayOffset);
    const region = regions[(index + 1) % regions.length];
    const project = projects[(index + 1) % projects.length];
    const department = departments[(index + 1) % departments.length];
    const amount = 12_000 + ((seq * 977) % 35_000);
    if (index % 5 === 4) {
      transactions.push(tx(`cx-${seq}`, date, `Euro consulting ${seq}`, 'EUR', [
        { accountId: 'cx-bank-eur', amountCents: amount },
        { accountId: 'cx-income', amountCents: -amount, dimensions: { region, department, project } },
      ], 1.1, { type: 'actual' }));
    } else if (index % 4 === 3) {
      transactions.push(tx(`cx-${seq}`, date, `Shared project costs ${seq}`, 'USD', [
        { accountId: 'cx-costs', amountCents: amount, dimensions: { region, department, project },
          splitAllocations: [
            { dimensions: { region, department: departments[(departments.indexOf(department) + 1) % 3], project }, weight: 0.6 },
            { dimensions: { region, department: departments[(departments.indexOf(department) + 2) % 3], project: projects[(projects.indexOf(project) + 1) % 3] }, weight: 0.4 },
          ] },
        { accountId: 'cx-bank', amountCents: -amount },
      ], 1, { type: 'actual' }));
    } else if (index % 2 === 0) {
      transactions.push(tx(`cx-${seq}`, date, `Consulting receipt ${seq}`, 'USD', [
        { accountId: 'cx-bank', amountCents: amount },
        { accountId: 'cx-income', amountCents: -amount, dimensions: { region, department, project } },
      ], 1, { type: 'actual' }));
    } else {
      const cost = Math.round(amount * 0.35);
      transactions.push(tx(`cx-${seq}`, date, `Project cost ${seq}`, 'USD', [
        { accountId: 'cx-costs', amountCents: cost, dimensions: { region, department, project } },
        { accountId: 'cx-bank', amountCents: -cost },
      ], 1, { type: 'actual' }));
    }
  }
  const customers: Customer[] = ['Cedar Client', 'Dune Client', 'Elm Client'].map((name, i) => ({ id: `cx-customer-${i + 1}`, uid: UID, workspaceId: SAMPLE_WORKSPACE_ID, name, status: 'active' } as unknown as Customer));
  const vendors: Vendor[] = ['Cedar Supplier', 'Dune Supplier', 'Elm Supplier'].map((name, i) => ({ id: `cx-vendor-${i + 1}`, uid: UID, workspaceId: SAMPLE_WORKSPACE_ID, name, status: 'active' } as unknown as Vendor));
  const invoices: Invoice[] = [
    { id: 'cx-inv-1', uid: UID, workspaceId: SAMPLE_WORKSPACE_ID, number: 'CX-001', customerId: customers[0].id, customerName: customers[0].name, date: `${lastYear}-02-01`, dueDate: `${lastYear}-03-01`, status: 'paid', amountCents: 220_000, amountPaidCents: 220_000, currency: 'USD', items: [] },
    { id: 'cx-inv-2', uid: UID, workspaceId: SAMPLE_WORKSPACE_ID, number: 'CX-002', customerId: customers[1].id, customerName: customers[1].name, date: `${lastYear}-06-01`, dueDate: `${lastYear}-07-01`, status: 'partially_paid', amountCents: 180_000, amountPaidCents: 90_000, currency: 'USD', items: [] },
    { id: 'cx-inv-3', uid: UID, workspaceId: SAMPLE_WORKSPACE_ID, number: 'CX-003', customerId: customers[2].id, customerName: customers[2].name, date: `${lastYear}-10-01`, dueDate: `${lastYear}-11-01`, status: 'sent', amountCents: 150_000, amountPaidCents: 0, currency: 'USD', items: [] },
  ] as unknown as Invoice[];
  const bills = [
    { id: 'cx-bill-1', uid: UID, workspaceId: SAMPLE_WORKSPACE_ID, vendorId: vendors[0].id, vendorName: vendors[0].name, number: 'CB-001', date: `${lastYear}-02-15`, dueDate: `${lastYear}-03-15`, status: 'paid', currency: 'USD', exchangeRate: 1, amountCents: 90_000, taxAmountCents: 0, amountPaidCents: 90_000, settledByRecordsCents: 0 },
    { id: 'cx-bill-2', uid: UID, workspaceId: SAMPLE_WORKSPACE_ID, vendorId: vendors[1].id, vendorName: vendors[1].name, number: 'CB-002', date: `${lastYear}-05-15`, dueDate: `${lastYear}-06-15`, status: 'partially_paid', currency: 'USD', exchangeRate: 1, amountCents: 120_000, taxAmountCents: 0, amountPaidCents: 50_000, settledByRecordsCents: 0 },
    { id: 'cx-bill-3', uid: UID, workspaceId: SAMPLE_WORKSPACE_ID, vendorId: vendors[2].id, vendorName: vendors[2].name, number: 'CB-003', date: `${lastYear}-10-15`, dueDate: `${lastYear}-11-15`, status: 'unpaid', currency: 'USD', exchangeRate: 1, amountCents: 75_000, taxAmountCents: 0, amountPaidCents: 0, settledByRecordsCents: 0 },
  ] as unknown as Bill[];
  // The invoices and bills are in the ledger too, so the aging lists and the balance sheet agree.
  const post = (id: string, date: string, description: string, lines: Array<{ accountId: string; amountCents: number }>, metadata: Record<string, unknown>) =>
    transactions.push(tx(id, date, description, 'USD', lines, 1, metadata));
  post('cx-inv-1-post', `${lastYear}-02-01`, 'Invoice CX-001', [{ accountId: 'cx-ar', amountCents: 220_000 }, { accountId: 'cx-income', amountCents: -220_000 }], { type: 'invoice-accrual', invoiceId: 'cx-inv-1', customerId: 'cx-customer-1' });
  post('cx-inv-1-paid', `${lastYear}-03-01`, 'Payment CX-001', [{ accountId: 'cx-bank', amountCents: 220_000 }, { accountId: 'cx-ar', amountCents: -220_000 }], { type: 'invoice-payment', invoiceId: 'cx-inv-1', customerId: 'cx-customer-1' });
  post('cx-inv-2-post', `${lastYear}-06-01`, 'Invoice CX-002', [{ accountId: 'cx-ar', amountCents: 180_000 }, { accountId: 'cx-income', amountCents: -180_000 }], { type: 'invoice-accrual', invoiceId: 'cx-inv-2', customerId: 'cx-customer-2' });
  post('cx-inv-2-paid', `${lastYear}-07-01`, 'Part payment CX-002', [{ accountId: 'cx-bank', amountCents: 90_000 }, { accountId: 'cx-ar', amountCents: -90_000 }], { type: 'invoice-payment', invoiceId: 'cx-inv-2', customerId: 'cx-customer-2' });
  post('cx-inv-3-post', `${lastYear}-10-01`, 'Invoice CX-003', [{ accountId: 'cx-ar', amountCents: 150_000 }, { accountId: 'cx-income', amountCents: -150_000 }], { type: 'invoice-accrual', invoiceId: 'cx-inv-3', customerId: 'cx-customer-3' });
  post('cx-bill-1-post', `${lastYear}-02-15`, 'Bill CB-001', [{ accountId: 'cx-costs', amountCents: 90_000 }, { accountId: 'cx-ap', amountCents: -90_000 }], { type: 'bill-accrual', billId: 'cx-bill-1', vendorId: 'cx-vendor-1' });
  post('cx-bill-1-paid', `${lastYear}-03-15`, 'Payment CB-001', [{ accountId: 'cx-ap', amountCents: 90_000 }, { accountId: 'cx-bank', amountCents: -90_000 }], { type: 'bill-payment', billId: 'cx-bill-1', vendorId: 'cx-vendor-1' });
  post('cx-bill-2-post', `${lastYear}-05-15`, 'Bill CB-002', [{ accountId: 'cx-costs', amountCents: 120_000 }, { accountId: 'cx-ap', amountCents: -120_000 }], { type: 'bill-accrual', billId: 'cx-bill-2', vendorId: 'cx-vendor-2' });
  post('cx-bill-2-paid', `${lastYear}-06-15`, 'Part payment CB-002', [{ accountId: 'cx-ap', amountCents: 50_000 }, { accountId: 'cx-bank', amountCents: -50_000 }], { type: 'bill-payment', billId: 'cx-bill-2', vendorId: 'cx-vendor-2' });
  post('cx-bill-3-post', `${lastYear}-10-15`, 'Bill CB-003', [{ accountId: 'cx-costs', amountCents: 75_000 }, { accountId: 'cx-ap', amountCents: -75_000 }], { type: 'bill-accrual', billId: 'cx-bill-3', vendorId: 'cx-vendor-3' });
  const creditNoteDate = `${lastYear}-11-15`;
  const creditNotes = [{
    id: 'cx-cn-1', uid: UID, workspaceId: SAMPLE_WORKSPACE_ID, number: 'CX-CN-001',
    customerId: customers[2].id, customerName: customers[2].name,
    date: creditNoteDate, status: 'applied', currency: 'USD', exchangeRate: 1, amountCents: 30_000, remainingCents: 0,
    refundedCents: 30_000, refundTransactionIds: ['cx-cn-1-post'],
    reason: 'Consulting service credit', createdAt: creditNoteDate, updatedAt: creditNoteDate,
    lines: [{ description: 'Consulting service credit', quantity: 1, rateCents: 30_000, amountCents: 30_000, accountId: 'cx-income' }],
  }];
  post('cx-cn-1-post', creditNoteDate, 'Credit note CX-CN-001 refund', [
    { accountId: 'cx-income', amountCents: 30_000 }, { accountId: 'cx-bank', amountCents: -30_000 },
  ], { type: 'credit-refund', refundOfCreditId: 'cx-cn-1', creditKind: 'customer', customerId: 'cx-customer-3', documentAmountCents: 30_000 });
  const bankLines = [
    { id: 'cx-bl-1', uid: UID, workspaceId: SAMPLE_WORKSPACE_ID, accountId: 'cx-bank', date: `${lastYear}-03-01`, description: 'Deposit Cedar Client', amountCents: 220_000, currency: 'USD', status: 'matched', matchedTransactionId: 'cx-inv-1-paid', matchedPaymentId: 'cx-inv-1-paid-record' },
    { id: 'cx-bl-2', uid: UID, workspaceId: SAMPLE_WORKSPACE_ID, accountId: 'cx-bank', date: `${lastYear}-07-01`, description: 'Deposit Dune Client', amountCents: 90_000, currency: 'USD', status: 'matched', matchedTransactionId: 'cx-inv-2-paid', matchedPaymentId: 'cx-inv-2-paid-record' },
    { id: 'cx-bl-3', uid: UID, workspaceId: SAMPLE_WORKSPACE_ID, accountId: 'cx-bank', date: `${lastYear}-03-15`, description: 'Payment Cedar Supplier', amountCents: -90_000, currency: 'USD', status: 'matched', matchedTransactionId: 'cx-bill-1-paid', matchedPaymentId: 'cx-bill-1-paid-record' },
    { id: 'cx-bl-4', uid: UID, workspaceId: SAMPLE_WORKSPACE_ID, accountId: 'cx-bank', date: `${lastYear}-06-15`, description: 'Payment Dune Supplier', amountCents: -50_000, currency: 'USD', status: 'matched', matchedTransactionId: 'cx-bill-2-paid', matchedPaymentId: 'cx-bill-2-paid-record' },
    { id: 'cx-bl-5', uid: UID, workspaceId: SAMPLE_WORKSPACE_ID, accountId: 'cx-bank', date: creditNoteDate, description: 'Refund Elm Client credit note', amountCents: -30_000, currency: 'USD', status: 'matched', matchedTransactionId: 'cx-cn-1-post' },
  ];
  return {
    name: 'Complex sample business', currency: 'USD',
    dimensions: [
      { id: 'region', name: 'Region', role: 'informational' },
      { id: 'department', name: 'Department', role: 'informational' },
      { id: 'project', name: 'Project', role: 'informational' },
    ],
    tables: {
      chartAccounts: accounts as unknown as Array<Record<string, unknown>>, transactions: transactions as unknown as Array<Record<string, unknown>>,
      dimensionNodes: dimensionNodes as unknown as Array<Record<string, unknown>>,
      customers: customers as unknown as Array<Record<string, unknown>>, vendors: vendors as unknown as Array<Record<string, unknown>>,
      invoices: invoices as unknown as Array<Record<string, unknown>>, bills: bills as unknown as Array<Record<string, unknown>>,
      creditNotes: creditNotes as unknown as Array<Record<string, unknown>>,
      bankLines: bankLines as unknown as Array<Record<string, unknown>>,
      paymentAllocations: [], projects: [],
      payments: paymentRecords(transactions, [
        ['cx-inv-1-paid', invoices[0]!], ['cx-inv-2-paid', invoices[1]!], ['cx-bill-1-paid', bills[0]!], ['cx-bill-2-paid', bills[1]!],
      ]),
    },
  };
}

function emptyBook(): GuestSampleBookData {
  return { name: 'Empty sample books', currency: 'USD', dimensions: [], tables: { chartAccounts: [], transactions: [], dimensionNodes: [], customers: [], vendors: [], invoices: [], bills: [], payments: [], paymentAllocations: [], projects: [] } };
}

export function buildGuestSampleBook(kind: GuestSampleBook, today = getLocalDateISO()): GuestSampleBookData {
  if (kind === 'simple') return simpleBook(today);
  if (kind === 'five-shops') return fiveShopsBook(today);
  if (kind === 'complex') return complexBook(today);
  return emptyBook();
}

/** Replace the guest books with one made-up sample book; only the guest copy changes. */
export function loadGuestSampleBook(kind: GuestSampleBook, today = getLocalDateISO()): GuestSampleBookData {
  const book = buildGuestSampleBook(kind, today);
  const session = guestSession();
  if (!session) throw new Error('The sample books are not open.');
  const oldWorkspace = guestRows('workspaces').find(row => row.id === SAMPLE_WORKSPACE_ID)?.data || {};
  // CRM rows the guest made are kept when the sample book changes.
  const keptTables = new Set(['leads', 'deals']);
  const operations: GuestOperation[] = guestTableNames(session).filter(table => table !== 'workspaces' && !keptTables.has(table))
    .flatMap(table => guestRows(table).map(row => ({ op: 'delete' as const, table, id: row.id })));
  if (guestRows('leads').length === 0 && guestRows('deals').length === 0) {
    const crm = guestCrmSampleRows(SAMPLE_WORKSPACE_ID);
    for (const record of crm.leads) operations.push({ op: 'set', table: 'leads', id: record.id, data: { ...record } });
    for (const record of crm.deals) operations.push({ op: 'set', table: 'deals', id: record.id, data: { ...record } });
  }
  for (const [table, rows] of Object.entries(book.tables)) {
    for (const row of rows) {
      const id = String(row.id);
      operations.push({ op: 'set' as const, table, id, data: { ...row, workspaceId: SAMPLE_WORKSPACE_ID } });
    }
  }
  const created = getLocalDateISO();
  operations.push({ op: 'set', table: 'workspaces', id: SAMPLE_WORKSPACE_ID, data: {
    ...oldWorkspace, id: SAMPLE_WORKSPACE_ID, uid: UID, workspaceId: SAMPLE_WORKSPACE_ID,
    name: book.name, currency: book.currency, defaultCurrency: book.currency, dimensions: book.dimensions, taxProfiles: {}, createdAt: created,
  } });
  writeGuestBatch(operations, session);
  publishGuestCompany();
  return book;
}

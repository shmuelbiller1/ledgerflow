/**
 * Personal pages, step 6 ("Keep this"): one small fictional business with five shops, for the tests.
 *
 * Five Location values, one Electricity account, sales and electricity for last year and this year, two unpaid
 * contractor bills, and one split electricity entry shared between two shops. The second business uses Project
 * instead of Location. Nothing here touches a real workspace: the tests seed it into the test database only.
 */
import type { Bill, ChartAccount, DimensionNode, Payment, Transaction, Vendor } from '../../../../types';
import { getLocalDateISO } from '../../../../lib/calendarDate';

export interface FiveShop {
  id: string;
  name: string;
}

export const FIVE_SHOPS: readonly FiveShop[] = [
  { id: 'alder', name: 'Alder Shop' },
  { id: 'birch', name: 'Birch Shop' },
  { id: 'cedar', name: 'Cedar Shop' },
  { id: 'dogwood', name: 'Dogwood Shop' },
  { id: 'elm', name: 'Elm Shop' },
];

/** Two units under Alder Shop, used by the real-report hierarchy test. */
export const ALDER_UNITS: readonly FiveShop[] = [
  { id: 'alder-unit-1', name: 'Unit 1' },
  { id: 'alder-unit-2', name: 'Unit 2' },
];

/** Monthly sales and electricity per shop, in the books' minor units (cents / fils / yen). */
const SALES: Record<string, number> = { alder: 210_000, birch: 245_000, cedar: 185_000, dogwood: 310_000, elm: 275_000 };
const ELECTRICITY: Record<string, number> = { alder: 15_400, birch: 21_200, cedar: 11_800, dogwood: 26_300, elm: 18_600 };

const SHOP_ACCOUNTS: ChartAccount[] = [
  { id: 'shop-bank', code: '1000', name: 'Bank', type: 'asset', subtype: 'bank', balanceCents: 0 },
  { id: 'shop-income', code: '4000', name: 'Sales income', type: 'income', subtype: 'sales', balanceCents: 0 },
  { id: 'shop-electricity', code: '5100', name: 'Electricity', type: 'expense', subtype: 'utilities', balanceCents: 0 },
  { id: 'shop-repairs', code: '5200', name: 'Repairs', type: 'expense', subtype: 'maintenance', balanceCents: 0 },
  { id: 'shop-ap', code: '2100', name: 'Accounts payable', type: 'liability', subtype: 'accounts-payable', balanceCents: 0 },
] as unknown as ChartAccount[];

const PROJECT_ACCOUNTS: ChartAccount[] = [
  { id: 'proj-bank', code: '1000', name: 'Bank', type: 'asset', subtype: 'bank', balanceCents: 0 },
  { id: 'proj-income', code: '4000', name: 'Project income', type: 'income', subtype: 'sales', balanceCents: 0 },
  { id: 'proj-costs', code: '5100', name: 'Project costs', type: 'expense', subtype: 'costs', balanceCents: 0 },
] as unknown as ChartAccount[];

const monthOf = (year: number, month: number) => `${year}-${String(month).padStart(2, '0')}`;

/** Months of the whole year before today, and of this year up to today. A day after today is put on today. */
function monthsThrough(today: string): Array<{ year: number; month: number; date: (day: number) => string }> {
  const year = Number(today.slice(0, 4));
  const lastMonth = Number(today.slice(5, 7));
  const out: Array<{ year: number; month: number; date: (day: number) => string }> = [];
  for (const y of [year - 1, year]) {
    for (let month = 1; month <= 12; month++) {
      if (y === year && month > lastMonth) continue;
      out.push({
        year: y, month,
        date: (day: number) => {
          const value = `${monthOf(y, month)}-${String(day).padStart(2, '0')}`;
          return value > today ? today : value;
        },
      });
    }
  }
  return out;
}

function entry(workspaceId: string, id: string, date: string, description: string, currency: string,
  lines: Array<{ accountId: string; amountCents: number; dimensions?: Record<string, string>; splitAllocations?: Array<{ dimensions: Record<string, string>; weight: number }>; description?: string }>,
  metadata?: Record<string, unknown>): Transaction {
  const total = lines.reduce((sum, line) => sum + (line.amountCents > 0 ? line.amountCents : 0), 0);
  return {
    id, workspaceId, date, description, status: 'posted', currency, exchangeRate: 1, totalAmountCents: total,
    ...(metadata ? { metadata } : {}),
    lines: lines.map((line, index) => ({
      id: `${id}-L${index + 1}`, accountId: line.accountId, amountCents: line.amountCents,
      baseAmountCents: line.amountCents, debitCents: line.amountCents > 0 ? line.amountCents : 0,
      creditCents: line.amountCents < 0 ? -line.amountCents : 0,
      ...(line.dimensions ? { dimensions: line.dimensions } : {}),
      ...(line.splitAllocations ? { splitAllocations: line.splitAllocations } : {}),
      ...(line.description ? { description: line.description } : {}),
    })),
  } as unknown as Transaction;
}

export interface FiveShopsBooks {
  workspaceId: string;
  currency: string;
  accounts: ChartAccount[];
  dimensionNodes: DimensionNode[];
  transactions: Transaction[];
  vendors: Vendor[];
  bills: Bill[];
  payments: Payment[];
  /** a second business that uses Project, with the same kind of page */
  secondBusiness: {
    workspaceId: string;
    currency: string;
    accounts: ChartAccount[];
    dimensionNodes: DimensionNode[];
    transactions: Transaction[];
  };
}

/** Sales and electricity for five shops in last year and this year, two unpaid contractor bills, one split entry. */
export function fiveShopsBooks(currency: string, workspaceId = 'five-shops', withUnits = false, today = getLocalDateISO()): FiveShopsBooks {
  const transactions: Transaction[] = [];
  let seq = 1;
  const months = monthsThrough(today);
  for (const { year, month, date } of months) {
    const salesDate = date(5);
    for (const shop of FIVE_SHOPS) {
      const id = `fh-${seq++}`;
      transactions.push(entry(workspaceId, id, salesDate, `Sales ${shop.name} ${monthOf(year, month)}`, currency, [
        { accountId: 'shop-bank', amountCents: SALES[shop.id] },
        { accountId: 'shop-income', amountCents: -SALES[shop.id], dimensions: { location: shop.id }, description: `Sales ${shop.name}` },
      ]));
    }
    // Electricity for each shop, paid from the bank. In March one bill is shared between two shops.
    const powerDate = date(12);
    for (const shop of FIVE_SHOPS) {
      if (month === 3) continue;
      const id = `fh-${seq++}`;
      transactions.push(entry(workspaceId, id, powerDate, `Electricity ${shop.name} ${monthOf(year, month)}`, currency, [
        { accountId: 'shop-electricity', amountCents: ELECTRICITY[shop.id], dimensions: { location: shop.id }, description: `Electricity ${shop.name}` },
        { accountId: 'shop-bank', amountCents: -ELECTRICITY[shop.id] },
      ]));
    }
    if (month === 3) {
      // one split electricity entry shared 3:2 between Alder Shop and Cedar Shop
      const total = 42_000;
      transactions.push(entry(workspaceId, `fh-split-${year}`, date(14), `Electricity shared ${monthOf(year, month)}`, currency, [
        { accountId: 'shop-electricity', amountCents: total, dimensions: { location: 'alder' },
          splitAllocations: [{ dimensions: { location: 'alder' }, weight: 0.6 }, { dimensions: { location: 'cedar' }, weight: 0.4 }],
          description: 'Electricity shared Alder/Cedar' },
        { accountId: 'shop-bank', amountCents: -total },
      ]));
    }
  }
  // One repair paid in the last year per shop, so repairs have last-year figures too.
  const lastYear = Number(today.slice(0, 4)) - 1;
  for (const shop of FIVE_SHOPS) {
    const amount = 40_000 + shop.id.length * 5_000;
    transactions.push(entry(workspaceId, `fh-repair-${shop.id}`, `${lastYear}-06-18`, `Repair ${shop.name}`, currency, [
      { accountId: 'shop-repairs', amountCents: amount, dimensions: { location: shop.id }, description: `Repair ${shop.name}` },
      { accountId: 'shop-bank', amountCents: -amount },
    ]));
  }
  if (withUnits) {
    for (const year of [lastYear, Number(today.slice(0, 4))]) {
      for (const [index, unit] of ALDER_UNITS.entries()) {
        const sale = index === 0 ? 55_000 : 70_000;
        const electricity = index === 0 ? 4_500 : 6_200;
        const saleDate = `${year}-07-15` > today ? today : `${year}-07-15`;
        const powerDate = `${year}-08-15` > today ? today : `${year}-08-15`;
        transactions.push(entry(workspaceId, `fh-unit-sale-${unit.id}-${year}`, saleDate, `Sales ${unit.name} ${year}`, currency, [
          { accountId: 'shop-bank', amountCents: sale },
          { accountId: 'shop-income', amountCents: -sale, dimensions: { location: unit.id }, description: `Sales ${unit.name}` },
        ]));
        transactions.push(entry(workspaceId, `fh-unit-power-${unit.id}-${year}`, powerDate, `Electricity ${unit.name} ${year}`, currency, [
          { accountId: 'shop-electricity', amountCents: electricity, dimensions: { location: unit.id }, description: `Electricity ${unit.name}` },
          { accountId: 'shop-bank', amountCents: -electricity },
        ]));
      }
    }
  }

  const vendor = { id: 'vendor-contractor', workspaceId, name: 'Oakview Contractors', email: 'billing@oakview.example', phone: '' } as unknown as Vendor;
  const paymentDate = `${lastYear}-09-20`;
  const payments = [{
    id: 'payment-contractor-2', uid: 'owner', workspaceId, number: `PAY-OUT-${lastYear}-001`,
    direction: 'made', contactId: vendor.id, contactName: vendor.name, vendorId: vendor.id, entityName: vendor.name,
    method: 'bank_transfer', paymentMethod: 'bank_transfer', reference: `PAY-${lastYear}-001`,
    date: paymentDate, paymentDate, currency, exchangeRate: 1, amountCents: 25_000,
    status: 'posted', depositAccountId: 'shop-bank', cashAccountId: 'shop-bank', offsetAccountId: 'shop-ap',
    allocations: [{ documentId: 'bill-contractor-2', documentType: 'bill', amountCents: 25_000 }],
    unappliedCents: 0, unappliedBaseCents: 0, billId: 'bill-contractor-2', ledgerTransactionId: 'fh-bill-2-payment',
    createdAt: paymentDate, updatedAt: paymentDate,
  }] as unknown as Payment[];
  const bills = [
    {
      id: 'bill-contractor-1', uid: 'owner', workspaceId, vendorId: vendor.id, vendorName: vendor.name, number: `BILL-${lastYear}-001`,
      date: `${lastYear}-04-20`, dueDate: `${lastYear}-05-20`, status: 'unpaid', currency, exchangeRate: 1,
      amountCents: 148_000, taxAmountCents: 0, amountPaidCents: 0, settledByRecordsCents: 0,
    },
    {
      id: 'bill-contractor-2', uid: 'owner', workspaceId, vendorId: vendor.id, vendorName: vendor.name, number: `BILL-${lastYear}-002`,
      date: `${lastYear}-09-08`, dueDate: `${lastYear}-10-08`, status: 'partially_paid', currency, exchangeRate: 1,
      amountCents: 95_000, taxAmountCents: 0, amountPaidCents: 25_000, settledByRecordsCents: 25_000,
    },
  ] as unknown as Bill[];
  // The bills are in the ledger too: expense and accounts payable, then the part paid from the bank.
  transactions.push(entry(workspaceId, 'fh-bill-1', `${lastYear}-04-20`, 'Contractor bill', currency, [
    { accountId: 'shop-repairs', amountCents: 148_000, description: 'Contractor bill' },
    { accountId: 'shop-ap', amountCents: -148_000 },
  ], { type: 'bill-accrual', billId: 'bill-contractor-1', vendorId: vendor.id }));
  transactions.push(entry(workspaceId, 'fh-bill-2', `${lastYear}-09-08`, 'Contractor bill part paid', currency, [
    { accountId: 'shop-repairs', amountCents: 95_000, description: 'Contractor bill' },
    { accountId: 'shop-ap', amountCents: -95_000 },
  ], { type: 'bill-accrual', billId: 'bill-contractor-2', vendorId: vendor.id }));
  transactions.push(entry(workspaceId, 'fh-bill-2-payment', paymentDate, 'Contractor bill payment', currency, [
    { accountId: 'shop-ap', amountCents: 25_000 },
    { accountId: 'shop-bank', amountCents: -25_000 },
  ], { type: 'payment-posting', paymentId: 'payment-contractor-2', billId: 'bill-contractor-2', vendorId: vendor.id }));

  const secondId = 'second-business';
  const secondTx: Transaction[] = [];
  let projectSeq = 1;
  const projectSales: Record<string, number> = { 'p-alpha': 320_000, 'p-beta': 175_000 };
  for (const { year, month, date } of monthsThrough(today)) {
    for (const project of ['p-alpha', 'p-beta']) {
      const amount = projectSales[project];
      secondTx.push(entry(secondId, `b2-${projectSeq++}`, date(9), `Project fee ${project} ${monthOf(year, month)}`, currency, [
        { accountId: 'proj-bank', amountCents: amount },
        { accountId: 'proj-income', amountCents: -amount, dimensions: { project }, description: `Project fee ${project}` },
      ]));
      const cost = Math.round(amount * 0.35);
      secondTx.push(entry(secondId, `b2-${projectSeq++}`, date(19), `Project cost ${project} ${monthOf(year, month)}`, currency, [
        { accountId: 'proj-costs', amountCents: cost, dimensions: { project } },
        { accountId: 'proj-bank', amountCents: -cost },
      ]));
    }
  }

  return {
    workspaceId, currency, accounts: SHOP_ACCOUNTS, dimensionNodes: [
      ...FIVE_SHOPS.map(shop => ({ id: shop.id, dimensionId: 'location', description: shop.name, status: 'active' as const })),
      ...(withUnits ? ALDER_UNITS.map(unit => ({ id: unit.id, dimensionId: 'location', description: unit.name, status: 'active' as const, parentId: 'alder' })) : []),
    ],
    transactions, vendors: [vendor], bills, payments,
    secondBusiness: {
      workspaceId: secondId, currency, accounts: PROJECT_ACCOUNTS,
      dimensionNodes: [
        { id: 'p-alpha', dimensionId: 'project', description: 'Project Alpha', status: 'active' },
        { id: 'p-beta', dimensionId: 'project', description: 'Project Beta', status: 'active' },
      ],
      transactions: secondTx,
    },
  };
}

/** The page Flo offers for the shops: electricity, income and profit (compared with last year) and unpaid contractors. */
export function fiveShopsPage(labels: { name?: string; shop?: string; when?: string; compare?: string } = {}) {
  const name = labels.name?.trim() || 'My shops';
  const shop = labels.shop?.trim() || 'Shop';
  const when = labels.when?.trim() || 'When';
  const compare = labels.compare?.trim() || 'Compare with';
  return {
    name,
    choices: [
      { id: 'shop', name: shop, value: 'alder', sets: 'label' as const, label: 'location' },
      { id: 'when', name: when, values: ['this-year', 'this-month', 'last-year'], value: 'this-year', sets: 'period' as const },
      { id: 'against', name: compare, values: ['none', 'previous', 'lastYear'], value: 'lastYear', sets: 'compare' as const },
    ],
    bricks: [
      { id: 'electricity', report: 'profit-and-loss', period: 'this-year', compare: 'lastYear', account: 'shop-electricity', listensTo: ['shop', 'when', 'against'] },
      { id: 'income', report: 'profit-and-loss', period: 'this-year', compare: 'lastYear', account: 'shop-income', listensTo: ['shop', 'when', 'against'] },
      { id: 'profit', report: 'profit-and-loss', period: 'this-year', compare: 'lastYear', listensTo: ['shop', 'when', 'against'] },
      { id: 'bills', report: 'ap-aging-summary', period: 'this-year', vendor: 'vendor-contractor', listensTo: ['when'] },
    ],
  } as const;
}

export const FIVE_SHOPS_PAGE = fiveShopsPage();

/** The same page for the second business, with Project in place of Location. */
export const PROJECT_PAGE = {
  name: 'My projects',
  choices: [
    { id: 'picked', name: 'Project', value: 'p-alpha', sets: 'label', label: 'project' },
    { id: 'when', name: 'When', values: ['this-year', 'this-month', 'last-year'], value: 'this-year', sets: 'period' },
    { id: 'against', name: 'Compare with', values: ['none', 'previous', 'lastYear'], value: 'lastYear', sets: 'compare' },
  ],
  bricks: [
    { id: 'income', report: 'profit-and-loss', period: 'this-year', compare: 'lastYear', account: 'proj-income', listensTo: ['picked', 'when', 'against'] },
  ],
} as const;

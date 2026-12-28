/**
 * Personal pages, step 6 ("Keep this"): one small fictional business with five houses, for the tests.
 *
 * Five Property values, one Electricity account, rent and electricity for last year and this year, two unpaid
 * contractor bills, and one split electricity entry shared between two houses. The second business uses Project
 * instead of Property. Nothing here touches a real workspace: the tests seed it into the test database only.
 */
import type { Bill, ChartAccount, DimensionNode, Transaction, Vendor } from '../../types';

export interface FiveHouse {
  id: string;
  name: string;
}

export const FIVE_HOUSES: readonly FiveHouse[] = [
  { id: 'alder', name: 'Alder House' },
  { id: 'birch', name: 'Birch House' },
  { id: 'cedar', name: 'Cedar House' },
  { id: 'dogwood', name: 'Dogwood House' },
  { id: 'elm', name: 'Elm House' },
];

/** Two units under Alder House, used by the real-report hierarchy test. */
export const ALDER_UNITS: readonly FiveHouse[] = [
  { id: 'alder-unit-1', name: 'Unit 1' },
  { id: 'alder-unit-2', name: 'Unit 2' },
];

/** Monthly rent and electricity per house, in the books' minor units (cents / fils / yen). */
const RENT: Record<string, number> = { alder: 210_000, birch: 245_000, cedar: 185_000, dogwood: 310_000, elm: 275_000 };
const ELECTRICITY: Record<string, number> = { alder: 15_400, birch: 21_200, cedar: 11_800, dogwood: 26_300, elm: 18_600 };

const PROPERTY_ACCOUNTS: ChartAccount[] = [
  { id: 'house-bank', code: '1000', name: 'Bank', type: 'asset', subtype: 'bank', balanceCents: 0 },
  { id: 'house-income', code: '4000', name: 'Rent income', type: 'income', subtype: 'sales', balanceCents: 0 },
  { id: 'house-electricity', code: '5100', name: 'Electricity', type: 'expense', subtype: 'utilities', balanceCents: 0 },
  { id: 'house-repairs', code: '5200', name: 'Repairs', type: 'expense', subtype: 'maintenance', balanceCents: 0 },
] as unknown as ChartAccount[];

const PROJECT_ACCOUNTS: ChartAccount[] = [
  { id: 'proj-bank', code: '1000', name: 'Bank', type: 'asset', subtype: 'bank', balanceCents: 0 },
  { id: 'proj-income', code: '4000', name: 'Project income', type: 'income', subtype: 'sales', balanceCents: 0 },
  { id: 'proj-costs', code: '5100', name: 'Project costs', type: 'expense', subtype: 'costs', balanceCents: 0 },
] as unknown as ChartAccount[];

const monthOf = (year: number, month: number) => `${year}-${String(month).padStart(2, '0')}`;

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

export interface FiveHousesBooks {
  workspaceId: string;
  currency: string;
  accounts: ChartAccount[];
  dimensionNodes: DimensionNode[];
  transactions: Transaction[];
  vendors: Vendor[];
  bills: Bill[];
  /** a second business that uses Project, with the same kind of page */
  secondBusiness: {
    workspaceId: string;
    currency: string;
    accounts: ChartAccount[];
    dimensionNodes: DimensionNode[];
    transactions: Transaction[];
  };
}

/** Rent and electricity for five houses in last year and this year, two unpaid contractor bills, one split entry. */
export function fiveHousesBooks(currency: string, workspaceId = 'five-houses', withUnits = false): FiveHousesBooks {
  const transactions: Transaction[] = [];
  let seq = 1;
  for (const year of [2025, 2026]) {
    for (let month = 1; month <= 12; month++) {
      const date = `${monthOf(year, month)}-05`;
      for (const house of FIVE_HOUSES) {
        if (year === 2026 && month === 12) continue;
        const id = `fh-${seq++}`;
        transactions.push(entry(workspaceId, id, date, `Rent ${house.name} ${monthOf(year, month)}`, currency, [
          { accountId: 'house-bank', amountCents: RENT[house.id] },
          { accountId: 'house-income', amountCents: -RENT[house.id], dimensions: { property: house.id }, description: `Rent ${house.name}` },
        ]));
      }
      // Electricity for each house, paid from the bank. In March 2026 one bill is shared between two houses.
      for (const house of FIVE_HOUSES) {
        if (year === 2026 && (month === 3 || month === 12)) continue;
        const id = `fh-${seq++}`;
        transactions.push(entry(workspaceId, id, `${monthOf(year, month)}-12`, `Electricity ${house.name} ${monthOf(year, month)}`, currency, [
          { accountId: 'house-electricity', amountCents: ELECTRICITY[house.id], dimensions: { property: house.id }, description: `Electricity ${house.name}` },
          { accountId: 'house-bank', amountCents: -ELECTRICITY[house.id] },
        ]));
      }
      if (month === 3) {
        // one split electricity entry shared 3:2 between Alder House and Cedar House
        const total = 42_000;
        transactions.push(entry(workspaceId, `fh-split-${year}`, `${monthOf(year, month)}-14`, `Electricity shared ${monthOf(year, month)}`, currency, [
          { accountId: 'house-electricity', amountCents: total, dimensions: { property: 'alder' },
            splitAllocations: [{ dimensions: { property: 'alder' }, weight: 0.6 }, { dimensions: { property: 'cedar' }, weight: 0.4 }],
            description: 'Electricity shared Alder/Cedar' },
          { accountId: 'house-bank', amountCents: -total },
        ]));
      }
    }
  }
  // One repair paid in 2025 per house, so repairs have last-year figures too.
  for (const house of FIVE_HOUSES) {
    const amount = 40_000 + house.id.length * 5_000;
    transactions.push(entry(workspaceId, `fh-repair-${house.id}`, '2025-06-18', `Repair ${house.name}`, currency, [
      { accountId: 'house-repairs', amountCents: amount, dimensions: { property: house.id }, description: `Repair ${house.name}` },
      { accountId: 'house-bank', amountCents: -amount },
    ]));
  }
  if (withUnits) {
    for (const year of [2025, 2026]) {
      for (const [index, unit] of ALDER_UNITS.entries()) {
        const rent = index === 0 ? 55_000 : 70_000;
        const electricity = index === 0 ? 4_500 : 6_200;
        transactions.push(entry(workspaceId, `fh-unit-rent-${unit.id}-${year}`, `${year}-07-15`, `Rent ${unit.name} ${year}`, currency, [
          { accountId: 'house-bank', amountCents: rent },
          { accountId: 'house-income', amountCents: -rent, dimensions: { property: unit.id }, description: `Rent ${unit.name}` },
        ]));
        transactions.push(entry(workspaceId, `fh-unit-power-${unit.id}-${year}`, `${year}-08-15`, `Electricity ${unit.name} ${year}`, currency, [
          { accountId: 'house-electricity', amountCents: electricity, dimensions: { property: unit.id }, description: `Electricity ${unit.name}` },
          { accountId: 'house-bank', amountCents: -electricity },
        ]));
      }
    }
  }

  const vendor = { id: 'vendor-contractor', workspaceId, name: 'Oakview Contractors', email: 'billing@oakview.example', phone: '' } as unknown as Vendor;
  const bills = [
    {
      id: 'bill-contractor-1', uid: 'owner', workspaceId, vendorId: vendor.id, vendorName: vendor.name, number: 'BILL-2026-001',
      date: '2026-04-20', dueDate: '2026-05-20', status: 'unpaid', currency, exchangeRate: 1,
      amountCents: 148_000, taxAmountCents: 0, amountPaidCents: 0, settledByRecordsCents: 0,
    },
    {
      id: 'bill-contractor-2', uid: 'owner', workspaceId, vendorId: vendor.id, vendorName: vendor.name, number: 'BILL-2026-002',
      date: '2026-09-08', dueDate: '2026-10-08', status: 'partially_paid', currency, exchangeRate: 1,
      amountCents: 95_000, taxAmountCents: 0, amountPaidCents: 25_000, settledByRecordsCents: 0,
    },
  ] as unknown as Bill[];

  const secondId = 'second-business';
  const secondTx: Transaction[] = [];
  let projectSeq = 1;
  const projectRent: Record<string, number> = { 'p-alpha': 320_000, 'p-beta': 175_000 };
  for (const year of [2025, 2026]) {
    for (let month = 1; month <= 12; month++) {
      for (const project of ['p-alpha', 'p-beta']) {
        const amount = projectRent[project];
        secondTx.push(entry(secondId, `b2-${projectSeq++}`, `${monthOf(year, month)}-09`, `Project fee ${project} ${monthOf(year, month)}`, currency, [
          { accountId: 'proj-bank', amountCents: amount },
          { accountId: 'proj-income', amountCents: -amount, dimensions: { project }, description: `Project fee ${project}` },
        ]));
        const cost = Math.round(amount * 0.35);
        secondTx.push(entry(secondId, `b2-${projectSeq++}`, `${monthOf(year, month)}-19`, `Project cost ${project} ${monthOf(year, month)}`, currency, [
          { accountId: 'proj-costs', amountCents: cost, dimensions: { project } },
          { accountId: 'proj-bank', amountCents: -cost },
        ]));
      }
    }
  }

  return {
    workspaceId, currency, accounts: PROPERTY_ACCOUNTS, dimensionNodes: [
      ...FIVE_HOUSES.map(house => ({ id: house.id, dimensionId: 'property', description: house.name, status: 'active' as const })),
      ...(withUnits ? ALDER_UNITS.map(unit => ({ id: unit.id, dimensionId: 'property', description: unit.name, status: 'active' as const, parentId: 'alder' })) : []),
    ],
    transactions, vendors: [vendor], bills,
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

/** The page Flo offers for the houses: electricity, income and profit (compared with last year) and unpaid contractors. */
export const FIVE_HOUSES_PAGE = {
  name: 'My houses',
  choices: [
    { id: 'house', name: 'House', value: 'alder', sets: 'label', label: 'property' },
    { id: 'when', name: 'When', values: ['this-year', 'this-month', 'last-year'], value: 'this-year', sets: 'period' },
    { id: 'against', name: 'Compare with', values: ['none', 'previous', 'lastYear'], value: 'lastYear', sets: 'compare' },
  ],
  bricks: [
    { id: 'electricity', report: 'profit-and-loss', period: 'this-year', compare: 'lastYear', account: 'house-electricity', listensTo: ['house', 'when', 'against'] },
    { id: 'income', report: 'profit-and-loss', period: 'this-year', compare: 'lastYear', account: 'house-income', listensTo: ['house', 'when', 'against'] },
    { id: 'profit', report: 'profit-and-loss', period: 'this-year', compare: 'lastYear', listensTo: ['house', 'when', 'against'] },
    { id: 'bills', report: 'ap-aging-summary', period: 'this-year', vendor: 'vendor-contractor', listensTo: ['when'] },
  ],
} as const;

/** The same page for the second business, with Project in place of Property. */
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

/**
 * RCC-1: one set of books for the report-consumer contract tests (src/tests/rcc1-report-consumer-contract.test.tsx).
 *
 * Every property, project and department carries a different amount, so a filter that is ignored, broadened or
 * read as another value gives a different figure, never the right one by accident. Amounts are in the books'
 * minor units (cents for USD, yen for JPY); the same numbers are used for both currencies.
 *
 * Labels: property NORTH (P1 "House 1", P2 "House 2" beneath it) and P3 "House 3"; project ROOF / POOL;
 * department FRONT / BACK. Value rows are stored as the label commands store them: row id
 * `${workspace}_${label}_${code}`, the code in `data.id`.
 *
 *   T8  2025-12-15  sale        P1 ROOF FRONT  50,000   (the year before: balances only)
 *   T1  2026-02-01  sale        P1 ROOF FRONT 100,000
 *   T2  2026-03-01  sale        P2 POOL FRONT  30,000
 *   T3  2026-04-01  sale        P3 ROOF BACK    7,000
 *   T4  2026-05-01  stock cost  P1 POOL FRONT   4,000
 *   T5  2026-05-15  repairs     P1 POOL BACK    2,000
 *   T6  2026-06-01  repairs     P2 ROOF BACK      500
 *   T7  2026-07-01  repairs        ROOF BACK    1,000  split 60 % P1 (600) / 40 % P3 (400)
 *   T9  2026-08-01  sale DRAFT  P1               9,999  (never counted)
 *   T10 2026-09-01  sale in EUR P2 ROOF FRONT  €10.00 = 1,234 in the books' currency
 *   T11 2026-10-01  bank fee    no labels        300
 *   Account opening balances (typed on the account, no label): Cash 10,000, Owner's equity 10,000.
 */
import type { Firestore } from '../../server/db/firestore';

export const RCC1_PERIOD = { startDate: '2026-01-01', endDate: '2026-12-31' } as const;

export const RCC1_DIMENSIONS = [
  { id: 'property', name: 'Property' },
  { id: 'project', name: 'Project' },
  { id: 'department', name: 'Department' },
];

export const RCC1_NODES = [
  { id: 'NORTH', dimensionId: 'property', description: 'North region' },
  { id: 'P1', dimensionId: 'property', description: 'House 1', parentId: 'NORTH' },
  { id: 'P2', dimensionId: 'property', description: 'House 2', parentId: 'NORTH' },
  { id: 'P3', dimensionId: 'property', description: 'House 3' },
  { id: 'ROOF', dimensionId: 'project', description: 'Roof job' },
  { id: 'POOL', dimensionId: 'project', description: 'Pool job' },
  { id: 'FRONT', dimensionId: 'department', description: 'Front office' },
  { id: 'BACK', dimensionId: 'department', description: 'Back office' },
];

export const RCC1_ACCOUNTS = [
  { key: 'cash', name: 'Cash', code: '1000', type: 'asset', category: 'Cash', openingBalanceCents: 10_000 },
  { key: 'equity', name: "Owner's equity", code: '3000', type: 'equity', category: 'Equity', openingBalanceCents: 10_000 },
  { key: 'sales', name: 'Sales', code: '4000', type: 'revenue', category: 'Revenue' },
  { key: 'cogs', name: 'Stock cost', code: '5000', type: 'cost_of_goods', category: 'COGS' },
  { key: 'repairs', name: 'Repairs', code: '6100', type: 'expense', category: 'Repairs' },
  { key: 'fees', name: 'Bank fees', code: '6900', type: 'expense', category: 'Bank Charges' },
];

/**
 * Hand-worked answers for 2026 (minor units). Income, stock cost, other expenses, net; each traced to the entries above.
 * The four rows of a label add back to the whole: FRONT 127,234 + BACK 3,500 + no department −300 = 130,434.
 */
export const RCC1_EXPECTED = {
  whole: { income: 138_234, cogs: 4_000, expense: 3_800, net: 130_434 }, // T1+T2+T3+T10 · T4 · T5+T6+T7+T11
  p1: { income: 100_000, cogs: 4_000, expense: 2_600, net: 93_400 }, // T1 · T4 · T5 + 600 of T7
  p1OrP2: { income: 131_234, cogs: 4_000, expense: 3_100, net: 124_134 }, // + T2 + T10 · + T6
  p1AndRoof: { income: 100_000, cogs: 0, expense: 600, net: 99_400 }, // T1 · 600 of T7 (T4, T5 are POOL)
  roofNotP2: { income: 107_000, cogs: 0, expense: 1_000, net: 106_000 }, // T1 + T3 · T7 (T6, T10 are P2)
  front: { income: 131_234, cogs: 4_000, expense: 0, net: 127_234 },
  back: { income: 7_000, cogs: 0, expense: 3_500, net: 3_500 },
} as const;

/** P1's labelled cash since the beginning: T8 + T1 − T4 − T5 − 600 of T7 (the account's own 10,000 opening is not labelled). */
export const RCC1_P1_CASH = 50_000 + 100_000 - 4_000 - 2_000 - 600;

export async function seedRcc1Books(db: Firestore, ws: string, currency: string, members: { owner: string; viewer: string }): Promise<{ id: (key: string) => string }> {
  const id = (key: string) => `${ws}_${key}`;
  await db.collection('workspaces').doc(ws).set({
    uid: members.owner, members: [members.owner, members.viewer], roles: { [members.viewer]: 'viewer' },
    name: `RCC-1 ${currency}`, currency, timezone: 'UTC', dimensions: RCC1_DIMENSIONS,
  });
  for (const { key, ...account } of RCC1_ACCOUNTS) await db.collection('chartAccounts').doc(id(key)).set({ ...account, workspaceId: ws });
  for (const node of RCC1_NODES) await db.collection('dimensionNodes').doc(`${ws}_${node.dimensionId}_${node.id}`).set({ ...node, workspaceId: ws });
  const labels = (property: string | null, project: string | null, department: string | null) => ({
    ...(property ? { property } : {}), ...(project ? { project } : {}), ...(department ? { department } : {}),
  });
  const entry = (key: string, date: string, debit: string, credit: string, cents: number, dims: Record<string, string>, extra: Record<string, unknown> = {}) =>
    db.collection('transactions').doc(id(key)).set({
      workspaceId: ws, date, description: key, status: 'completed', type: 'actual', currency, dimensions: dims,
      lines: [{ accountId: id(debit), amountCents: cents }, { accountId: id(credit), amountCents: -cents }], ...extra,
    });
  await entry('T8', '2025-12-15', 'cash', 'sales', 50_000, labels('P1', 'ROOF', 'FRONT'));
  await entry('T1', '2026-02-01', 'cash', 'sales', 100_000, labels('P1', 'ROOF', 'FRONT'));
  await entry('T2', '2026-03-01', 'cash', 'sales', 30_000, labels('P2', 'POOL', 'FRONT'));
  await entry('T3', '2026-04-01', 'cash', 'sales', 7_000, labels('P3', 'ROOF', 'BACK'));
  await entry('T4', '2026-05-01', 'cogs', 'cash', 4_000, labels('P1', 'POOL', 'FRONT'));
  await entry('T5', '2026-05-15', 'repairs', 'cash', 2_000, labels('P1', 'POOL', 'BACK'));
  await entry('T6', '2026-06-01', 'repairs', 'cash', 500, labels('P2', 'ROOF', 'BACK'));
  const split = [{ weight: 60, dimensions: { property: 'P1' } }, { weight: 40, dimensions: { property: 'P3' } }];
  await db.collection('transactions').doc(id('T7')).set({
    workspaceId: ws, date: '2026-07-01', description: 'T7', status: 'completed', type: 'actual', currency, dimensions: labels(null, 'ROOF', 'BACK'),
    lines: [{ accountId: id('repairs'), amountCents: 1_000, splitAllocations: split }, { accountId: id('cash'), amountCents: -1_000, splitAllocations: split }],
  });
  await entry('T9', '2026-08-01', 'cash', 'sales', 9_999, labels('P1', null, null), { status: 'draft' });
  await db.collection('transactions').doc(id('T10')).set({
    workspaceId: ws, date: '2026-09-01', description: 'T10', status: 'completed', type: 'actual', currency: 'EUR', dimensions: labels('P2', 'ROOF', 'FRONT'),
    lines: [{ accountId: id('cash'), amountCents: 1_000, baseAmountCents: 1_234 }, { accountId: id('sales'), amountCents: -1_000, baseAmountCents: -1_234 }],
  });
  await entry('T11', '2026-10-01', 'fees', 'cash', 300, {});
  return { id };
}

export async function removeRcc1Books(db: Firestore, ws: string): Promise<void> {
  for (const table of ['transactions', 'chartAccounts', 'dimensionNodes', 'workspaces']) {
    await db.pool.query(`delete from public."${table}" where workspace_id = $1 or id = $1`, [ws]).catch(() => {});
  }
}

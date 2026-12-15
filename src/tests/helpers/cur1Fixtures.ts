import type { ChartAccount, DimensionNode, Transaction } from '../../types';

// Two source minor units split equally. Convert once, then largest remainder:
// EUR .02 × 1.5 = USD .03; USD .02 × 150 = JPY 3;
// EUR .02 × .3337 = KWD .006674 → 7 fils. Never convert the halves.
export const CUR1_CASES = [
  { books: 'USD', source: 'EUR', rate: 1.5, whole: 3, parts: [2, 1] },
  { books: 'JPY', source: 'USD', rate: 150, whole: 3, parts: [2, 1] },
  { books: 'KWD', source: 'EUR', rate: 0.3337, whole: 7, parts: [4, 3] },
  // Exact half-minor ties expose asymmetric negative rounding on legacy reversals.
  { books: 'USD', source: 'EUR', rate: 1.25, whole: 3, parts: [2, 1] },
  { books: 'JPY', source: 'USD', rate: 125, whole: 3, parts: [2, 1] },
  { books: 'KWD', source: 'EUR', rate: 0.125, whole: 3, parts: [2, 1] },
] as const;
export const cur1Accounts = [
  { id: 'expense', uid: 'u', workspaceId: 'w', name: 'Repairs', code: '6000', type: 'expense', category: 'Operating Expenses', balanceCents: 0 },
  { id: 'cash', uid: 'u', workspaceId: 'w', name: 'Cash', code: '1000', type: 'asset', category: 'Cash', balanceCents: 0 },
] as ChartAccount[];
export const cur1Nodes = ['Alpha', 'Beta'].map(id => ({ id, dimensionId: 'project', description: id })) as DimensionNode[];
export function cur1Entry(c: typeof CUR1_CASES[number], extra: Partial<Transaction> = {}): Transaction {
  return { id: 'split-fx', uid: 'u', workspaceId: 'w', date: '2026-03-01', description: 'Split foreign repairs',
    type: 'actual', status: 'completed', currency: c.source, exchangeRate: c.rate, totalAmountCents: 2,
    lines: [
      { id: 'cost', accountId: 'expense', amountCents: 2, splitAllocations: cur1Nodes.map(n => ({ dimensions: { project: n.id }, weight: 1 })) },
      { id: 'bank', accountId: 'cash', amountCents: -2 },
    ], ...extra } as Transaction;
}

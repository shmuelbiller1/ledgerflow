/* eslint-disable @typescript-eslint/no-explicit-any -- audit probe: seeds partial records into typed APIs */
// P-06-2: the paid deep audit (1,200 credits) sums revenue only for accounts of type 'revenue'.
// The chart templates and the default chart use type 'income', so revenue reads 0, EBITDA is minus
// the expenses, the valuation is $0 and concentration is "healthy". Draft and void invoices count as receivables.
// Run: env NODE_ENV=test npx tsx audit/production-review/probes/p06-deep-audit-income.ts
import { processDeepAuditInBackground } from '../../../src/server/services/deepAuditWorker';

const today = new Date();
const daysAgo = (n: number) => new Date(today.getTime() - n * 86_400_000).toISOString().slice(0, 10);
const tables: Record<string, Array<Record<string, unknown>>> = {
  chartAccounts: [
    { id: 'bank', workspaceId: 'ws1', type: 'asset', name: 'Bank' },
    { id: 'sales', workspaceId: 'ws1', type: 'income', name: 'Sales' },       // as every template makes it
    { id: 'rent', workspaceId: 'ws1', type: 'expense', name: 'Rent' },
  ],
  transactions: [
    // 100,000.00 of sales from one customer, 20,000.00 of rent
    { id: 't1', workspaceId: 'ws1', date: daysAgo(40), status: 'posted', payee: 'Acme', lines: [{ accountId: 'bank', amountCents: 10_000_000 }, { accountId: 'sales', amountCents: -10_000_000 }] },
    { id: 't2', workspaceId: 'ws1', date: daysAgo(30), status: 'posted', payee: 'Landlord', lines: [{ accountId: 'rent', amountCents: 2_000_000 }, { accountId: 'bank', amountCents: -2_000_000 }] },
  ],
  invoices: [
    { id: 'inv_draft_1', workspaceId: 'ws1', status: 'draft', customerName: 'Draft Co', date: daysAgo(200), dueDate: daysAgo(200), currency: 'USD', amountCents: 5_000_000, totalCents: 5_000_000, items: [{ description: 'x', quantity: 1, unitPriceCents: 5_000_000, amountCents: 5_000_000 }] },
    { id: 'inv_void_1', workspaceId: 'ws1', status: 'void', customerName: 'Void Co', date: daysAgo(300), dueDate: daysAgo(300), currency: 'USD', amountCents: 3_000_000, totalCents: 3_000_000, items: [{ description: 'x', quantity: 1, unitPriceCents: 3_000_000, amountCents: 3_000_000 }] },
  ],
  inventory: [],
  workspaces: [{ id: 'ws1', name: 'Probe Co', currency: 'USD' }],
};
const writes: Record<string, unknown> = {};
const snap = (rows: Array<Record<string, unknown>>) => ({ docs: rows.map(r => ({ id: String(r.id), data: () => r })), empty: rows.length === 0 });
const db = {
  collection: (name: string) => ({
    where: (_f: string, _o: string, v: unknown) => ({ get: async () => snap((tables[name] || []).filter(r => r.workspaceId === v)) }),
    doc: (id: string) => ({
      get: async () => { const r = (tables[name] || []).find(x => x.id === id); return { exists: !!r, data: () => r }; },
      set: async (row: unknown) => { writes[`${name}/${id}`] = row; },
    }),
  }),
} as never;

const orig = setTimeout;
(globalThis as { setTimeout: unknown }).setTimeout = (fn: () => void) => orig(fn, 0);
await processDeepAuditInBackground(db, 'job1', 'ws1', 'u1').catch(e => console.log('worker threw:', (e as Error).message));
const job = writes['deepAuditJobs/job1'] as { status: string; error?: string; results?: Record<string, any> };
console.log('job status:', job?.status, job?.error || '');
const r = job?.results;
if (r) {
  console.log('ledger: sales 100,000.00 (type income), rent 20,000.00 -> real EBITDA 80,000.00');
  console.log('ebitdaCents:', r.valuationMatrix.ebitdaCents, '| impliedValuationBaseCents:', r.valuationMatrix.impliedValuationBaseCents, '| adjusted:', r.valuationMatrix.actualAdjustedValuationCents);
  console.log('concentration ratio:', r.concentrationRisk.maxClientContributionRatio, '| ranking:', JSON.stringify(r.concentrationRisk.ranking));
  console.log('receivables counted:', r.velocityArBleed.logs.map((l: any) => `${l.invoiceId} ${l.customerName} ${l.totalCents}`).join('; '));
  console.log('AR "capital drag" cents:', r.velocityArBleed.totalCapitalCostDragCents);
  console.log('narrative valuation line:', String(r.markdownNarrative).split('\n').filter((l: string) => l.includes('Valuation')).join(' / '));
}
console.log('billing trace written:', Object.keys(writes).some(k => k.startsWith('billingLedgerTraces/')));

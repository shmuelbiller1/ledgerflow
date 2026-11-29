// P-08-10: Consolidation screen (components/finance/Consolidation.tsx:19-27, registry 'consolidation') ->
// IntercompanyEliminationEngine.generateConsolidatedSummary (src/lib/intercompanyElimination.ts:43-108).
// Run: npx tsx audit/production-review/probes/p08-consolidation.ts
import { IntercompanyEliminationEngine } from '../../../src/lib/intercompanyElimination';
const income = new Set(['sales']); const expense = new Set(['rent']);
const isInc = (l: { accountId: string }) => income.has(l.accountId);
const isExp = (l: { accountId: string }) => expense.has(l.accountId);
const L = (accountId: string, amountCents: number, world: string) => ({ accountId, amountCents, dimensions: { world } });
const tx = [
  { id: 'sale', date: '2026-03-01', status: 'posted', description: 'US sale', lines: [L('bankUS', 5_000_000, 'US'), L('sales', -5_000_000, 'US')] },
  { id: 'rent', date: '2026-03-02', status: 'posted', description: 'UK rent', lines: [L('rent', 1_000_000, 'UK'), L('bankUK', -1_000_000, 'UK')] },
  { id: 'xfer', date: '2026-03-03', status: 'posted', description: 'Cash sent US -> UK', isIntercompany: true, lines: [L('bankUK', 2_000_000, 'UK'), L('bankUS', -2_000_000, 'US')] },
  { id: 'draft', date: '2026-03-04', status: 'draft', description: 'Draft invoice', lines: [L('ar', 3_000_000, 'US'), L('sales', -3_000_000, 'US')] },
  { id: 'fcst', date: '2026-12-01', status: 'forecast', type: 'forecast', description: 'Forecast sale', lines: [L('ar', 4_000_000, 'US'), L('sales', -4_000_000, 'US')] },
] as never[];
const s = IntercompanyEliminationEngine.generateConsolidatedSummary(tx, isInc as never, isExp as never);
console.log('books (posted only): US sales $50,000.00, UK rent $10,000.00, a $20,000.00 cash transfer US->UK (no P&L) -> consolidated revenue $50,000.00, expense $10,000.00, eliminations $0.00');
console.log(`screen: per entity ${s.worldStatements.map(w => `${w.world} rev $${(w.totalRevenueCents / 100).toFixed(2)} exp $${(w.totalExpenseCents / 100).toFixed(2)}`).join('; ')}`);
console.log(`screen: Intercompany Eliminations $${(s.eliminatedTransferCents / 100).toFixed(2)} | consolidated revenue $${(s.consolidatedRevenueCents / 100).toFixed(2)} expense $${(s.consolidatedExpenseCents / 100).toFixed(2)} net $${(s.consolidatedNetIncomeCents / 100).toFixed(2)}`);

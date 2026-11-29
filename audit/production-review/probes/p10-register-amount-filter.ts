/* eslint-disable @typescript-eslint/no-explicit-any -- audit probe: seeds partial records into typed APIs */
// P-10-5: register filter panel "Min Value" / "Max Value" (components/ledger/TransactionGridBody.tsx:344-345 and the max box below)
// and the AI query filter (components/intelligence/AICommandCenter.tsx:65-66, hooks/useAIActions.ts:100) put a raw number into
// filterCriteria.minAmount/maxAmount; lib/TransactionQueryEngine.ts:399-400 compares it with _normalized.absAmount, which is
// base minor units / 100 (kernel/ledger/LedgerEngine.ts:134). The typed-search path got the MU-01 currency fix (:80-82); these did not.
// Run: npx tsx audit/production-review/probes/p10-register-amount-filter.ts
import { TransactionQueryEngine } from '../../../src/lib/TransactionQueryEngine';
import { IntentResolver } from '../../../src/lib/intentResolver';
const mk = (id: string, minor: number) => ({ id, date: '2026-11-20', description: id, totalAmountCents: minor, status: 'posted', lines: [],
  _normalized: { absAmount: Math.abs(minor) / 100, sanitizedDescription: id, searchStr: id } });
const run = (currency: string, rows: any[], filterCriteria: any) => TransactionQueryEngine.query({ normalized: rows, filterCriteria, searchTerm: '',
  accounts: [], activeView: null, dimensionNodes: [], reverseDimensionIndex: new Map(), thresholds: { avg: 0, totalVolume: 0, percentiles: { top10: 0, top25: 0, bottom10: 0 } }, currency } as any).map((r: any) => r.id);
const jpy = [mk('lunch ¥5,000', 5000), mk('laptop ¥250,000', 250000), mk('van ¥900,000', 900000)];
console.log('JPY books, entries:', jpy.map(r => r.id).join(', '));
console.log('  grid Min Value typed 5000 (onChange: Number.parseFloat) ->', JSON.stringify(run('JPY', jpy, { minAmount: Number.parseFloat('5000') })));
console.log('  grid Max Value typed 300000 ->', JSON.stringify(run('JPY', jpy, { maxAmount: Number.parseFloat('300000') })));
console.log('  typed search "> 5000" (MU-01 path, for comparison) ->', JSON.stringify(run('JPY', jpy.map(r => ({ ...r })), null) && TransactionQueryEngine.query({ normalized: jpy, filterCriteria: null, searchTerm: '> 5000', accounts: [], activeView: null, dimensionNodes: [], reverseDimensionIndex: new Map(), thresholds: { avg: 0, totalVolume: 0, percentiles: { top10: 0, top25: 0, bottom10: 0 } }, currency: 'JPY' } as any).map((r: any) => r.id)));
const kwd = [mk('taxi KWD 1.250', 1250), mk('rent KWD 450.000', 450000)];
console.log('KWD books, entries:', kwd.map(r => r.id).join(', '));
console.log('  grid Min Value typed 100 (KWD 100) ->', JSON.stringify(run('KWD', kwd, { minAmount: 100 })), '(rent is KWD 450 and passes; a Min of KWD 1,000 also passes rent: ', JSON.stringify(run('KWD', kwd, { minAmount: 1000 })), ')');
const ai = IntentResolver.resolve('show expenses over 5000');
console.log(`JPY books, AI query "show expenses over 5000": minAmountCents ${ai.minAmountCents} -> filter.minAmount ${ai.minAmountCents! / 100} (AICommandCenter.tsx:65) ->`, JSON.stringify(run('JPY', jpy, { minAmount: ai.minAmountCents! / 100 })));

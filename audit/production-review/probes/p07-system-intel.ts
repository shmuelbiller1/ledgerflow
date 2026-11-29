// P-07-2: StrategicEngine.analyze (src/services/strategicEngine.ts) as the diagnostics console calls it
// (components/intelligence/DiagnosticConsole.tsx:70-100): revenue/expenses are all-time cash-impact totals, the burn is that
// span divided by 12, the previous period is invented as 90% of expenses, the tax line is a flat 25% of profit, and every
// money figure is "$" + cents/100 whatever the workspace currency. Here: a JPY workspace, ¥3,000,000 revenue, ¥5,000,000 expenses.
// Run: npx tsx audit/production-review/probes/p07-system-intel.ts
import { StrategicEngine } from '../../../src/services/strategicEngine';
const accounts = [
  { id: 'cash', name: 'Bank', type: 'asset', currency: 'JPY', balanceCents: 1_000_000 },
  { id: 'rev', name: 'Sales', type: 'revenue', currency: 'JPY' },
  { id: 'exp', name: 'Rent', type: 'expense', currency: 'JPY' },
] as never[];
const transactions = [
  { id: 't1', description: 'Sale', date: '2026-01-10', status: 'posted', currency: 'JPY', lines: [{ accountId: 'cash', amountCents: 3_000_000 }, { accountId: 'rev', amountCents: -3_000_000 }] },
  { id: 't2', description: 'Rent', date: '2026-02-10', status: 'posted', currency: 'JPY', lines: [{ accountId: 'exp', amountCents: 5_000_000 }, { accountId: 'cash', amountCents: -5_000_000 }] },
] as never[];
// exactly what DiagnosticConsole builds: JPY has 0 decimals, so these "cents" are yen
const realRevenue = 3_000_000, realExpenses = 5_000_000, totalCash = 1_000_000;
const monthlyBurn = (realExpenses - realRevenue) / 12;
const metrics = { kpis: { revenue: realRevenue, expenses: realExpenses, prevExpenses: Math.round(realExpenses * 0.9), totalCash, runwayMonths: Math.round((totalCash / monthlyBurn) * 10) / 10 } };
console.log('workspace currency JPY; cash ¥1,000,000; all-time revenue ¥3,000,000; all-time expenses ¥5,000,000');
try { StrategicEngine.analyze({ metrics, projects: [] } as never, transactions, accounts); console.log('1) metrics exactly as DiagnosticConsole builds them: returned'); }
catch (e) { console.log(`1) metrics exactly as DiagnosticConsole builds them: THROWS ${(e as Error).name}: ${(e as Error).message} -> the console prints "Error: AI service unavailable. Please check your connection."`); }
const withSeries = { kpis: { ...metrics.kpis }, timeSeries: [] };
console.log('2) the same metrics plus timeSeries: [] (what the insights would say once the crash is fixed):');
for (const i of StrategicEngine.analyze({ metrics: withSeries, projects: [] } as never, transactions, accounts)) console.log(`   [System Intel] ${i.title}: ${i.description}`);
const profitable = { kpis: { revenue: 5_000_000, expenses: 3_000_000, prevExpenses: 2_700_000, totalCash, runwayMonths: 99 }, timeSeries: [] };
console.log('3) revenue and expenses swapped (profit ¥2,000,000):');
for (const i of StrategicEngine.analyze({ metrics: profitable, projects: [] } as never, transactions, accounts)) if (/Tax/.test(i.title)) console.log(`   [System Intel] ${i.title}: ${i.description}`);

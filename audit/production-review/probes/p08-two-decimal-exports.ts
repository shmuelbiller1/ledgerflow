// P-08-5: CSV exports and the migration acceptance check that assume 2 decimals (src/lib/cashForecast13Week.ts:254-255,
// consignmentStock.ts:108, duplicateBills.ts:173, importAcceptance.ts:47-58). A JPY workspace stores yen as whole minor units.
// Run: npx tsx audit/production-review/probes/p08-two-decimal-exports.ts
import { cashForecastCsvRows } from '../../../src/lib/cashForecast13Week';
import { consignmentCsvRows } from '../../../src/lib/consignmentStock';
import { amountCents, compareImport, readSourceTrialBalance } from '../../../src/lib/importAcceptance';
const week = { index: 1, startDate: '2026-11-23', endDate: '2026-11-29', inflowCents: 500_000, outflowCents: 200_000, netCents: 300_000, closingCents: 1_300_000 };
console.log('13-week forecast CSV, JPY books (in ¥500,000, out ¥200,000, closing ¥1,300,000):', JSON.stringify(cashForecastCsvRows({ weeks: [week] } as never)[0]));
try { console.log('consignment CSV, JPY item at ¥1,200 x 3:', JSON.stringify(consignmentCsvRows([{ id: 'i1', name: 'Tea', sku: 'T1', consignment: 'at-customer', quantityAtHand: 3, unitCostCents: 1_200, measurementUnit: 'box' }] as never)[0])); }
catch (e) { console.log('consignment CSV: (shape differs)', (e as Error).message.slice(0, 80)); }
console.log('import acceptance amountCents("1,234,000") =', amountCents('1,234,000'), '(JPY books hold 1234000)  amountCents("1.250") =', amountCents('1.250'), '(KWD)');
const src = readSourceTrialBalance('Account,Debit,Credit\nBank,"1,234,000",\nCapital,,"1,234,000"\nTotal,"1,234,000","1,234,000"\n');
const accounts = [{ id: 'bank', name: 'Bank', type: 'asset', currency: 'JPY' }, { id: 'cap', name: 'Capital', type: 'equity', currency: 'JPY' }] as never[];
const ledger = [{ id: 'bank', debit: 1_234_000, credit: 0 }, { id: 'cap', debit: 0, credit: 1_234_000 }] as never[];
try { const a = compareImport(src, accounts, ledger); console.log('JPY books that match the source exactly -> accepted:', a.accepted, '| first difference:', JSON.stringify(a.differences[0] || a.checks.find(c => c.differenceCents))); }
catch (e) { console.log('compareImport:', (e as Error).message.slice(0, 120)); }

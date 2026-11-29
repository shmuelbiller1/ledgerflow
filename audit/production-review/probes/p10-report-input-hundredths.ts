/* eslint-disable @typescript-eslint/no-explicit-any -- audit probe: seeds partial records into typed APIs */
// P-10-4: three planning/report input boxes turn the typed amount into minor units with a fixed x100, then the result is used and
// shown in the books' (or receipt's) currency. The parsers are taken verbatim from the component source at run time.
//   reporting/CashForecast13WeekView.tsx:21-27 centsFromText (opening cash)   reporting/LandedCostPreviewReportView.tsx:43-48 toCents
//   planning/CashFlowPredictor.tsx:83 Math.round(hireSalaryDollars * 100)
// Run: npx tsx audit/production-review/probes/p10-report-input-hundredths.ts
import { readFileSync } from 'node:fs';
import { transformSync } from 'esbuild';
import { cashForecast13Week } from '../../../src/lib/cashForecast13Week';
import { landedCostPreview } from '../../../src/lib/landedCostPreview';
import { formatCurrency } from '../../../src/lib/moneyFormat';
import { TruthEngine } from '../../../src/modules/integrity/TruthEngine';
const grab = (file: string, re: RegExp, name: string) => {
  const m = readFileSync(file, 'utf8').match(re); if (!m) throw new Error('not found in ' + file);
  return new Function(transformSync(m[0], { loader: 'ts' }).code + `\nreturn ${name};`)() as (s: string) => number | undefined;
};
const centsFromText = grab('src/components/reporting/CashForecast13WeekView.tsx', /function centsFromText[\s\S]*?\n}\n/, 'centsFromText');
const toCents = grab('src/components/reporting/LandedCostPreviewReportView.tsx', /const toCents = [\s\S]*?\n};\n/, 'toCents');
const salary = readFileSync('src/components/planning/CashFlowPredictor.tsx', 'utf8').includes('Math.round(hireSalaryDollars * 100)');

for (const cur of ['JPY', 'KWD'] as const) {
  const typed = cur === 'JPY' ? '1000000' : '1000.000';
  const opening = centsFromText(typed)!;
  const r = cashForecast13Week({ asOf: '2026-11-29', homeCurrency: cur, openingCashCents: opening, weeks: 13, invoices: [], bills: [], recurring: [] } as any);
  console.log(`13-week cash forecast, ${cur} books, opening cash typed "${typed}" (${formatCurrency(TruthEngine.parseAmountToCents(typed, cur), cur)}):`);
  console.log(`  opening used ${opening} minor -> week 13 closing shows ${formatCurrency(r.weeks[r.weeks.length - 1].closingCents, cur)}`);
}
const extra = toCents('50000')!;
const lines = [{ id: 'a', description: 'Widgets', quantity: 100, unitCostCents: 2000 }];
const p: any = landedCostPreview(lines, extra, 'value');
console.log(`Landed cost preview, JPY receipt of 100 units at ¥2,000 (goods ¥200,000), freight typed "50000" (¥50,000):`);
console.log(`  extra used ${extra} minor -> freight ${formatCurrency(p.preview.extraCostCents, 'JPY')}, landed total ${formatCurrency(p.preview.landedCents, 'JPY')}, landed unit cost ${formatCurrency(p.preview.lines[0].landedUnitCents, 'JPY')} (correct ¥2,500)`);
console.log(`  the post panel beside it (LandedCostPostPanel.tsx:51) parses the same "50000" as ${TruthEngine.parseAmountToCents('50000', 'JPY')} minor`);
console.log(`Hiring what-if (CashFlowPredictor.tsx:83 uses Math.round(hireSalaryDollars * 100): ${salary}), JPY books, salary typed 6000000 (¥6,000,000):`);
console.log(`  annualBaseSalaryCents = ${Math.round(6_000_000 * 100)} -> ${formatCurrency(Math.round(6_000_000 * 100), 'JPY')} a year`);

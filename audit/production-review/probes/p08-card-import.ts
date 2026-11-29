// P-08-3: expense-claim corporate-card import (src/lib/corporateCardImport.ts:238 -> components/purchases/ExpenseClaims.tsx:257,44).
// The CSV is read in the claim currency's minor units, then each line's amount text is written as (minor / 100).toFixed(2)
// and read back with readAmountCents(text, { currency }) when the claim is built. Run:
// npx tsx audit/production-review/probes/p08-card-import.ts
import { parseCorporateCardCsv } from '../../../src/lib/corporateCardImport';
import { readAmountCents } from '../../../src/lib/utils';
const cases: Array<[string, string]> = [['USD', '120.50'], ['JPY', '5000'], ['KWD', '1.250']];
for (const [currency, typed] of cases) {
  const csv = `Date,Description,Amount,Currency\n2026-11-03,Hotel Tokyo,${typed},${currency}\n`;
  const r = parseCorporateCardCsv(csv, { claimCurrency: currency, existingBills: [] });
  const c = r.charges[0];
  const back = readAmountCents(c.amountText, { currency });
  console.log(`${currency}: statement says ${typed} -> charge.amountCents ${c.amountCents} -> line text "${c.amountText}" -> claim line amountCents ${back}${back === c.amountCents ? '  (same)' : `  (${back! > c.amountCents ? 'x' + back! / c.amountCents : '÷' + c.amountCents / back!})`}`);
}

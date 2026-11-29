// P-06-6: the document PDF (invoice, estimate, credit note, statement, bill...) formats every amount as cents/100 with 2
// decimals, whatever the currency. Amounts are stored in the currency's minor unit (parseAmountToCents: whole yen,
// fils for KWD), so a JPY 10,000 invoice prints "JPY 100.00" and a KWD 1.250 invoice prints "KWD 12.50".
// The email body for the same invoice (formatMoney) is right. Run: npx tsx audit/production-review/probes/p06-pdf-minor-units.ts
import { layoutDocumentPdf } from '../../../src/server/services/pdfService';
import { formatMoney } from '../../../src/lib/moneyFormat';
import { parseAmountToCents } from '../../../src/lib/moneyFormat';
for (const [currency, typed] of [['USD', '100.00'], ['JPY', '10000'], ['KWD', '1.250']] as const) {
  const cents = parseAmountToCents(typed, { currency });
  const layout = layoutDocumentPdf('invoice', { number: 'INV-1', date: '2026-11-20', currency, amountCents: cents, items: [{ description: 'Work', quantity: 1, amountCents: cents }] } as never, { name: 'Probe Co', currency } as never);
  const total = layout.summary.find(s => s.strong)?.value;
  console.log(`${currency}: typed "${typed}" -> stored ${cents} minor units | email body: ${formatMoney(cents, currency)} | PDF line: ${layout.rows[0].amount} | PDF total: ${total}`);
}

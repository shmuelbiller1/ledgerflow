// P-08-11: Xero documents import (src/lib/xeroDocumentsImport.ts:128-143, Settings > Xero documents import,
// components/platform/settings/XeroDocumentsImport.tsx:62,164). Amounts are always read as "major.2-decimals" x 100,
// whatever the workspace currency; the screen has no two-decimal guard (unlike StatementImporter.tsx:149-150).
// Run: npx tsx audit/production-review/probes/p08-xero-jpy.ts
import { readXeroDocumentsCsv } from '../../../src/lib/xeroDocumentsImport';
const csv = 'InvoiceNumber,ContactName,InvoiceDate,DueDate,Description,Quantity,UnitAmount,AccountCode,TaxAmount,Total,Currency\n' +
  'INV-100,Tanaka KK,01/10/2026,31/10/2026,Consulting,1,50000,200,5000,55000,JPY\n';
const r = readXeroDocumentsCsv(csv, { kind: 'invoices' as never, dateOrder: 'dmy', currency: 'JPY', accountCodes: ['200'] });
const d = r.documents[0];
console.log('Xero export (JPY org): INV-100 net ¥50,000, tax ¥5,000, total ¥55,000');
console.log(d ? `draft invoice: netCents ${d.netCents} taxCents ${d.taxCents} totalCents ${d.totalCents} (JPY minor unit = 1 yen -> shown as ¥${d.totalCents.toLocaleString('en-US')})` : `skipped: ${JSON.stringify(r.skipped)}`);
try {
  const kwd = readXeroDocumentsCsv(csv.replace(/50000,200,5000,55000,JPY/, '1.250,200,0.125,1.375,KWD'), { kind: 'invoices' as never, dateOrder: 'dmy', currency: 'KWD', accountCodes: ['200'] });
  console.log('KWD org, total KWD 1.375 ->', `totalCents ${kwd.documents[0]?.totalCents}`);
} catch (e) { console.log('KWD org, total KWD 1.375 -> refused:', (e as Error).message); }

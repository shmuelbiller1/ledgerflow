// P-08-9: Payment run "Pay and download bank file" (components/purchases/PaymentRunDialog.tsx:67-69,229 ->
// src/lib/paymentRun.ts:77-89). The amount column is csvMoney (always two decimals) beside the workspace currency.
// Run: npx tsx audit/production-review/probes/p08-payment-run-file.ts
import { bankFileRows } from '../../../src/lib/paymentRun';
const bank = () => ({ accountName: 'Vendor KK', accountNumber: 'JP0012345678', routingCode: 'MHCBJPJT' });
for (const [currency, minor, real] of [['USD', 125_000, '$1,250.00'], ['JPY', 500_000, '¥500,000'], ['KWD', 1_250, 'KWD 1.250']] as const) {
  const { headers, rows } = bankFileRows([{ partyId: 'v1', partyName: 'Vendor', amountCents: minor, allocations: [{ label: 'BILL-7', amountCents: minor }] } as never], bank, { date: '2026-11-23', currency });
  const r = Object.fromEntries(headers.map((h, i) => [h, rows[0][i]]));
  console.log(`${currency} workspace, bill due ${real} (stored ${minor}) -> bank file Amount="${r['Amount']}" Currency="${r['Currency']}"`);
}

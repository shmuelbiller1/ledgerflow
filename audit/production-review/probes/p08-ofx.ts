// P-08-4: OFX export (src/lib/ofx-exporter.ts, used by Settings > Export and Developer settings). CURDEF is the account's
// currency, TRNAMT is lineAmount() (the HOME-currency amount, txFilters.ts:91-95) / 100 with 2 decimals, and LEDGERBAL is
// today's balanceCents dated at the period end. Run: npx tsx audit/production-review/probes/p08-ofx.ts
import { generateOFX } from '../../../src/lib/ofx-exporter';
const pick = (ofx: string) => ['CURDEF', 'TRNAMT', 'BALAMT', 'DTASOF'].map(t => `${t}=${(ofx.match(new RegExp(`<${t}>([^\\n<]*)`)) || [])[1]}`).join(' ');
// 1) JPY books, JPY bank account: a ¥10,000 deposit (stored as 10000 minor units)
const jpy = { id: 'bank', name: 'Bank', type: 'asset', currency: 'JPY', balanceCents: 10_000 } as never;
const t1 = [{ id: 't1', date: '2026-10-05', description: 'Deposit', currency: 'JPY', lines: [{ accountId: 'bank', amountCents: 10_000 }, { accountId: 'sales', amountCents: -10_000 }] }] as never[];
console.log('JPY account, ¥10,000 deposit          ->', pick(generateOFX(t1, jpy, { startDate: '2026-10-01', endDate: '2026-10-31' } as never)));
// 2) USD books, EUR bank account: a €100.00 deposit at 1.10 (home amount stored on the line as baseAmountCents 11000)
const eur = { id: 'eurbank', name: 'EUR account', type: 'asset', currency: 'EUR', balanceCents: 10_000 } as never;
const t2 = [{ id: 't2', date: '2026-10-05', description: 'Deposit', currency: 'EUR', exchangeRate: 1.1, lines: [{ accountId: 'eurbank', amountCents: 10_000, baseAmountCents: 11_000 }, { accountId: 'sales', amountCents: -10_000, baseAmountCents: -11_000 }] }] as never[];
console.log('EUR account in USD books, €100.00 in  ->', pick(generateOFX(t2, eur, { startDate: '2026-10-01', endDate: '2026-10-31' } as never)));

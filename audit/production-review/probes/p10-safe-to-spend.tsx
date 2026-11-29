/* eslint-disable @typescript-eslint/no-explicit-any -- audit probe: seeds partial records into typed APIs */
// P-10-3: Dashboard "Live tax and spending" -> TaxReserveWidget (components/finance/TaxReserveWidget.tsx), autopilot mode.
// The probe renders the component's own source (copied at run time, only the initial mode set to 'autopilot' and the
// import paths rewritten) over a seeded store, so every figure below comes from the shipped code.
// Run: npx tsx audit/production-review/probes/p10-safe-to-spend.tsx
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { useLedgerStore } from '../../../src/stores/useLedgerStore';
import { useAuthStore } from '../../../src/stores/useAuthStore';
import { getLocalDateISO, addToDateISO } from '../../../src/lib/utils';
const src = readFileSync('src/components/finance/TaxReserveWidget.tsx', 'utf8')
  .replace("useState<'simple' | 'autopilot'>('simple')", "useState<'simple' | 'autopilot'>('autopilot')")
  .replaceAll("from '../../", "from '../../../../src/");
if (!src.includes("('autopilot')")) throw new Error('mode patch failed');
mkdirSync('audit/production-review/probes/.gen', { recursive: true });
writeFileSync('audit/production-review/probes/.gen/TaxReserveWidget.autopilot.tsx', src);
const { TaxReserveWidget } = await import('./.gen/TaxReserveWidget.autopilot.tsx');
const due = addToDateISO(getLocalDateISO(), { days: 5 });
const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
function run(label: string, currency: string, cash: number, bill: any) {
  const ws = { id: 'w1', name: label, currency } as any;
  // server rendering reads zustand's getInitialState() snapshot, so seed that object (setState alone is not seen)
  const seed = (store: any, patch: any) => { store.setState(patch); Object.assign(store.getInitialState(), patch); };
  (globalThis as any).window = { __ledgerBaseCurrency: currency }; // what the app sets for formatCurrency's default
  seed(useAuthStore, { currentWorkspaceId: 'w1', workspaces: [ws], getCurrentWorkspace: () => ws } as any);
  seed(useLedgerStore, { transactions: [], computedAccounts: [], accounts: [{ id: 'bank', name: 'Bank', type: 'asset', role: 'cash', balanceCents: cash, workspaceId: 'w1' }], bills: [bill] } as any);
  const t = text(renderToStaticMarkup(React.createElement(TaxReserveWidget)));
  const pick = (re: RegExp) => (t.match(re) || ['(not found)'])[0];
  console.log(`${label}:`);
  console.log('  ' + pick(/(All checks passed|Your safety margin|Critical outlays|Alert: Current)[\s\S]*?(buffer|balanced|purchases|early)\./));
  console.log('  ' + pick(/Lock [^ ]+ matching \d+ impending bills/));
  console.log('  ' + pick(/General Business Liability Insurance[^)]*\)/));
  console.log('  ' + pick(/Enterprise Software[^)]*\)/));
}
run('USD books, $10,000 cash; one $9,000 bill due in 5 days, $8,500 already paid ($500 left)', 'USD', 1_000_000,
  { id: 'b1', vendorName: 'Acme', number: '1', amountCents: 900_000, amountPaidCents: 850_000, status: 'partial', dueDate: due, currency: 'USD', workspaceId: 'w1' });
run('JPY books, ¥1,000,000 cash; one ¥100,000 bill due in 5 days, unpaid', 'JPY', 1_000_000,
  { id: 'b2', vendorName: 'Tokyo KK', number: '2', amountCents: 100_000, status: 'open', dueDate: due, currency: 'JPY', workspaceId: 'w1' });
run('USD books, $10,000 cash; one EUR bill of €1,000.00 (amountCents 100000, document currency) due in 5 days', 'USD', 1_000_000,
  { id: 'b3', vendorName: 'Berlin GmbH', number: '3', amountCents: 100_000, status: 'open', dueDate: due, currency: 'EUR', exchangeRate: 1.08, workspaceId: 'w1' });

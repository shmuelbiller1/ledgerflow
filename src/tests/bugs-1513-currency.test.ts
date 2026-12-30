/** Issue #1513, currency bugs: LB-12, LB-17, LB-18, LB-19. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { parseMT940Statement } from '../lib/mt940Parser';
import { explainNetProfit } from '../lib/algorithms/number-explainer';
import { StrategicEngine } from '../services/strategicEngine';
import { preparePayrollJournals } from '../server/services/payrollImportService';
import { plaidRowsAsBankLines } from '../areas/banking/server/plaidIngest';
import { subscribedPlan } from '../server/services/subscriptionLifecycleService';
import { PLANS } from '../lib/plans';
import type { ChartAccount, Transaction } from '../types';

const accounts = [
  { id: 'cash', name: 'Cash', type: 'asset', category: 'Cash' },
  { id: 'rev', name: 'Sales', type: 'revenue' },
] as unknown as ChartAccount[];
const sale = (date: string, minor: number) => ({
  id: date, date, payee: 'Acme', status: 'posted', totalAmountCents: minor,
  lines: [{ accountId: 'cash', amountCents: minor }, { accountId: 'rev', amountCents: -minor }],
}) as unknown as Transaction;

test('LB-19: a US-dollar payroll file is refused on books kept in another currency', async () => {
  const plan = { payDates: [], byId: new Map(), labels: undefined };
  for (const currency of ['ILS', 'JPY', 'KWD']) {
    await assert.rejects(
      preparePayrollJournals({} as never, { workspaceId: 'w', uid: 'u', provider: 'gusto' } as never, plan as never, { currency } as never),
      { status: 409, code: 'CURRENCY_MISMATCH' });
  }
  const usd = await preparePayrollJournals({} as never, { workspaceId: 'w', uid: 'u', provider: 'gusto' } as never, plan as never, { currency: 'USD' } as never);
  assert.equal(usd.currency, 'USD');
});

test('LB-12: MT940 amounts are read in the statement currency’s minor units', () => {
  const read = (currency: string, amount: string) =>
    parseMT940Statement(`:60F:C260901${currency}0,\n:61:260915C${amount}NTRF`)[0].amountCents;
  assert.equal(read('USD', '12,34'), 1234);
  assert.equal(read('JPY', '5000,'), 5000);
  assert.equal(read('KWD', '1,234'), 1234);
  assert.throws(() => parseMT940Statement(':61:260915C12,34NTRF'), /no currency/);
});

test('LB-18: the explanation prints the books’ currency at its own scale', () => {
  const { sentence } = explainNetProfit([sale('2026-09-10', 5000)], '2026-09', accounts, 'JPY') as { sentence: string };
  assert.match(sentence, /¥5,000/);
  assert.doesNotMatch(sentence, /\$/);
});

test('LB-17: the cash-flow forecast reads yen as whole units', () => {
  const txs = ['2026-05-10', '2026-06-10', '2026-07-10', '2026-08-10'].map(d => sale(d, 1000));
  const forecast = StrategicEngine.getForecast(txs, accounts, 5000, 'JPY');
  assert.ok(forecast);
  // 5,000 held and 1,000 a month coming in: divided by 100 this would stay near 5,000 + 60
  assert.ok(forecast.projections[5].balance > 8000, String(forecast.projections[5].balance));
});

test('LB-10: a bank row with no currency is not read as dollars in books without one', () => {
  const row = { transaction_id: 't1', date: '2026-09-15', amount: 5, account_id: 'a', name: 'Fee' };
  assert.throws(() => plaidRowsAsBankLines([row], { id: 'b' }, 'w'), /workspace currency/);
  assert.equal(plaidRowsAsBankLines([row], { id: 'b', workspaceCurrency: 'JPY' }, 'w')[0].amountCents, -5);
  assert.equal(plaidRowsAsBankLines([{ ...row, iso_currency_code: 'EUR' }], { id: 'b' }, 'w')[0].amountCents, -500);
});

test('LB-06: a subscription price is a plan only in US dollars', () => {
  const plan = PLANS.find(p => p.monthlyUsd > 0)!;
  const sub = (currency?: string) => ({ id: 's', items: { data: [{ price: { unit_amount: plan.monthlyUsd * 100, currency, recurring: { interval: 'month' } } }] } });
  assert.equal(subscribedPlan(sub('usd')), plan.id);
  assert.equal(subscribedPlan(sub('jpy')), null);
  assert.equal(subscribedPlan(sub(undefined)), null);
});

test('LB-17: an older foreign entry with no stored home amount is converted into the books’ currency', () => {
  const dollars = (date: string) => ({ ...sale(date, 10_000), currency: 'USD', exchangeRate: 150 }) as Transaction;
  const forecast = StrategicEngine.getForecast(['2026-05-10', '2026-06-10', '2026-07-10', '2026-08-10'].map(dollars), accounts, 0, 'JPY');
  // USD 100 at 150 is ¥15,000 a month, not ¥1,500,000
  assert.ok(forecast && forecast.projections[0].inflow < 100_000, String(forecast?.projections[0].inflow));
  assert.ok(forecast.projections[0].inflow > 10_000, String(forecast.projections[0].inflow));
});

/** The price page and Billing say how much AI each plan includes, and it is what the server holds the plan to. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { PLANS } from '../lib/plans';
import { aiCreditBalance } from '../lib/aiCredits';

test('every plan names its AI credits a month', () => {
  assert.deepEqual(PLANS.map(p => p.features.at(-1)), [
    '250 AI credits a month for Flo and receipt reading',
    '5,000 AI credits a month for Flo and receipt reading',
    '25,000 AI credits a month for Flo and receipt reading',
    '75,000 AI credits a month for Flo and receipt reading',
  ]);
  for (const p of PLANS) assert.ok(p.features.at(-1)!.startsWith(aiCreditBalance({ plan: p.id }, 0).included.toLocaleString('en-US')), p.id);
});

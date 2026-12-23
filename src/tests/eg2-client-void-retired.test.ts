/**
 * EG-2, LB-25: payments are posted and voided on the server only (paymentService, paymentVoidService). The browser's
 * old copy of the payment posting is gone, so it cannot come back into use and book a payment a second way.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { LedgerPostService } from '../services/LedgerPostService';

test('EG-2: the browser has no payment posting of its own', () => {
  assert.deepEqual(Object.getOwnPropertyNames(LedgerPostService).filter(name => /payment/i.test(name)), []);
  assert.equal(existsSync('src/services/ledgerPost/paymentPosting.ts'), false);
});

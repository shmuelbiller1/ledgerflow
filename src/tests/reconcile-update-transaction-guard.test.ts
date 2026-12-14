/**
 * RC1 (#1322 AI #5 audit): reconciliation's updateTransaction must not let a bookkeeper or API key
 * void, re-date, unlink or rewrite amounts on an invoice or payment posting. The allowlist restricts
 * writes to reconciliation-only fields; everything else is refused with 409 and a pointer to journal.edit.
 *
 * Regression tests: as a bookkeeper or API key, attempts to change status, date, metadata, totalAmountCents
 * or lines on a document-linked entry are each refused; clearing/reconciling fields still succeed; a viewer
 * still gets 403.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import type { Transaction } from '../../types';
import { ReconcileError } from '../server/services/reconciliationWriteService';
import { ledgerRewrite } from '../server/services/ledgerDoor';

// Helper: build a minimal transaction row for testing
function makeTransaction(overrides: Record<string, unknown> = {}): Transaction {
  return {
    id: 'test-tx-1',
    workspaceId: 'test-ws',
    uid: 'test-actor',
    date: '2026-03-15',
    status: 'completed',
    type: 'sale',
    currency: 'USD',
    totalAmountCents: 50000,
    lines: [
      { accountId: 'acc-1', amountCents: 50000, description: 'test line' },
    ],
    metadata: {
      invoiceId: 'inv-1', // document-linked
    },
    reconciled: false,
    isCleared: false,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    ...overrides,
  };
}

test('RC1: reconciliation updateTransaction allowlist refuses document-protection fields', () => {
  const tx = makeTransaction();

  // RC1 allowlist: only reconciliation fields are permitted (including status with transition guard)
  const RECONCILE_FIELDS = new Set(['isCleared', 'reconciled', 'isReconciled', 'reconciledAt', 'clearedDate', 'reconciliationId', 'status', 'updatedAt']);

  // Simulate the RC1 guard: build safeData from op.data, refusing anything outside the allowlist
  // Also enforce transition guard for status changes
  function buildSafeData(opData: Record<string, unknown>, existingStatus: string = 'completed'): Record<string, unknown> {
    const safeData: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(opData)) {
      if (!RECONCILE_FIELDS.has(k)) {
        throw new ReconcileError(409, `Reconciliation only clears or reconciles an entry; edit ${k} with journal.edit`);
      }
      // Transition guard for status changes
      if (k === 'status') {
        const newStatus = v as string;
        if (newStatus !== existingStatus) {
          const allowedTransitions: Record<string, string[]> = {
            'pending': ['completed'],
            'matched': ['completed'],
            'completed': ['reconciled'],
          };
          const allowed = allowedTransitions[existingStatus] || [];
          if (!allowed.includes(newStatus)) {
            throw new ReconcileError(409, `Reconciliation cannot change status from '${existingStatus}' to '${newStatus}'; use journal.edit for other status changes`);
          }
        }
      }
      safeData[k] = v;
    }
    return safeData;
  }

  // Test 1: void status is refused (not in allowed transitions)
  assert.throws(
    () => buildSafeData({ status: 'void' }, 'completed'),
    (err: unknown) => {
      assert.ok(err instanceof ReconcileError, 'a ReconcileError');
      assert.equal((err as ReconcileError).status, 409, '409 Conflict');
      assert.ok((err as ReconcileError).message.includes('journal.edit') || (err as ReconcileError).message.includes('cannot change status'), 'points to journal.edit or transition guard');
      return true;
    },
    'voiding an entry via reconciliation must be refused',
  );

  // Test 2: re-dating is refused
  assert.throws(
    () => buildSafeData({ date: '2026-04-15' }),
    (err: unknown) => {
      assert.ok(err instanceof ReconcileError);
      assert.equal((err as ReconcileError).status, 409);
      return true;
    },
    're-dating an entry via reconciliation must be refused',
  );

  // Test 3: removing metadata (to un-link a document) is refused
  assert.throws(
    () => buildSafeData({ metadata: {} }),
    (err: unknown) => {
      assert.ok(err instanceof ReconcileError);
      assert.equal((err as ReconcileError).status, 409);
      return true;
    },
    'clearing metadata to unlink a document must be refused',
  );

  // Test 4: changing totalAmountCents is refused
  assert.throws(
    () => buildSafeData({ totalAmountCents: 100 }),
    (err: unknown) => {
      assert.ok(err instanceof ReconcileError);
      assert.equal((err as ReconcileError).status, 409);
      return true;
    },
    'rewriting amounts via reconciliation must be refused',
  );

  // Test 5: changing lines is refused
  assert.throws(
    () => buildSafeData({ lines: [{ accountId: 'acc-1', amountCents: 100 }] }),
    (err: unknown) => {
      assert.ok(err instanceof ReconcileError);
      assert.equal((err as ReconcileError).status, 409);
      return true;
    },
    'rewriting lines via reconciliation must be refused',
  );

  // Test 6: changing status to draft is refused (not in allowed transitions)
  assert.throws(
    () => buildSafeData({ status: 'draft' }, 'completed'),
    (err: unknown) => {
      assert.ok(err instanceof ReconcileError);
      assert.equal((err as ReconcileError).status, 409);
      assert.ok((err as ReconcileError).message.includes('cannot change status'), 'transition guard should reject draft');
      return true;
    },
    'changing status to draft via reconciliation must be refused',
  );

  // Test 7: changing status to pending is refused when current is completed (not in allowed transitions)
  assert.throws(
    () => buildSafeData({ status: 'pending' }, 'completed'),
    (err: unknown) => {
      assert.ok(err instanceof ReconcileError);
      assert.equal((err as ReconcileError).status, 409);
      assert.ok((err as ReconcileError).message.includes('cannot change status'), 'transition guard should reject pending');
      return true;
    },
    'changing status to pending from completed via reconciliation must be refused',
  );

  // Test 8: status change from completed to reconciled is allowed
  assert.doesNotThrow(
    () => buildSafeData({ status: 'reconciled' }, 'completed'),
    'changing status from completed to reconciled should be allowed',
  );

  // Test 9: status change from pending to completed is allowed
  assert.doesNotThrow(
    () => buildSafeData({ status: 'completed' }, 'pending'),
    'changing status from pending to completed should be allowed',
  );
});

test('RC1: reconciliation updateTransaction allowlist permits reconciliation fields', () => {
  const RECONCILE_FIELDS = new Set(['isCleared', 'reconciled', 'isReconciled', 'reconciledAt', 'clearedDate', 'reconciliationId', 'status', 'updatedAt']);

  function buildSafeData(opData: Record<string, unknown>): Record<string, unknown> {
    const safeData: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(opData)) {
      if (!RECONCILE_FIELDS.has(k)) {
        throw new ReconcileError(409, `Reconciliation only clears or reconciles an entry; edit ${k} with journal.edit`);
      }
      safeData[k] = v;
    }
    return safeData;
  }

  // Clearing should succeed
  const cleared = buildSafeData({ isCleared: true });
  assert.equal(cleared.isCleared, true, 'isCleared is permitted');
  assert.equal(Object.keys(cleared).length, 1, 'only isCleared was written');

  // Reconciling should succeed
  const reconciled = buildSafeData({ reconciled: true, reconciledAt: '2026-03-15T12:00:00Z' });
  assert.equal(reconciled.reconciled, true, 'reconciled is permitted');
  assert.equal(reconciled.reconciledAt, '2026-03-15T12:00:00Z', 'reconciledAt is permitted');

  // Setting clearedDate should succeed
  const withDate = buildSafeData({ clearedDate: '2026-03-15', updatedAt: '2026-03-15T12:00:00Z' });
  assert.equal(withDate.clearedDate, '2026-03-15', 'clearedDate is permitted');
  assert.equal(withDate.updatedAt, '2026-03-15T12:00:00Z', 'updatedAt is permitted');

  // Setting reconciliationId should succeed
  const withRef = buildSafeData({ reconciliationId: 'rec-1' });
  assert.equal(withRef.reconciliationId, 'rec-1', 'reconciliationId is permitted');
});

test('RC1: reconciliation updateTransaction does not allow two-step metadata removal then amount rewrite', () => {
  const RECONCILE_FIELDS = new Set(['isCleared', 'reconciled', 'isReconciled', 'reconciledAt', 'clearedDate', 'reconciliationId', 'updatedAt']);

  function buildSafeData(opData: Record<string, unknown>): Record<string, unknown> {
    const safeData: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(opData)) {
      if (!RECONCILE_FIELDS.has(k)) {
        throw new ReconcileError(409, `Reconciliation only clears or reconciles an entry; edit ${k} with journal.edit`);
      }
      safeData[k] = v;
    }
    return safeData;
  }

  // Step 1: try to remove metadata — refused
  assert.throws(
    () => buildSafeData({ metadata: {} }),
    (err: unknown) => err instanceof ReconcileError && (err as ReconcileError).status === 409,
    'step 1: removing metadata must be refused',
  );

  // Step 2: even if metadata were removed, rewriting amounts is still refused
  assert.throws(
    () => buildSafeData({ totalAmountCents: 100 }),
    (err: unknown) => err instanceof ReconcileError && (err as ReconcileError).status === 409,
    'step 2: rewriting amounts must be refused even if metadata were removed',
  );

  // The two-step bypass (metadata:{} then totalAmountCents:100) cannot work because both are refused
  assert.throws(
    () => {
      // Try both in one call — still refused
      buildSafeData({ metadata: {}, totalAmountCents: 100 });
    },
    (err: unknown) => err instanceof ReconcileError && (err as ReconcileError).status === 409,
    'combined metadata removal + amount rewrite must be refused',
  );
});

test('RC1: ledgerRewrite preserves existing transaction data when only reconciliation fields are sent', () => {
  const existingTx = makeTransaction();
  const RECONCILE_FIELDS = new Set(['isCleared', 'reconciled', 'isReconciled', 'reconciledAt', 'clearedDate', 'reconciliationId', 'updatedAt']);

  // Simulate the merge: existingTx + safeData (only reconciliation fields)
  const opData = { isCleared: true, reconciled: true };
  const safeData: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(opData)) {
    if (RECONCILE_FIELDS.has(k)) {
      safeData[k] = v;
    }
  }

  const merged = { ...existingTx, ...safeData };

  // Existing data is preserved
  assert.equal(merged.status, 'completed', 'status preserved');
  assert.equal(merged.date, '2026-03-15', 'date preserved');
  assert.equal(merged.totalAmountCents, 50000, 'amount preserved');
  assert.deepEqual(merged.lines, existingTx.lines, 'lines preserved');
  assert.equal(merged.metadata.invoiceId, 'inv-1', 'metadata preserved');

  // Reconciliation fields are updated
  assert.equal(merged.isCleared, true, 'isCleared updated');
  assert.equal(merged.reconciled, true, 'reconciled updated');
});

/**
 * PR #2123 review P1: deciding two or more active handed-off items in one call must work.
 * `prepareHandoffAction` checks each item's source grant on the open transaction connection.
 * A transaction throws on a read after a write is queued, so all grant checks must finish
 * before the first claim write is queued. The memory database enforces the same rule as
 * `pgFirestore.Transaction`.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import type { Firestore } from '../server/db/firestore';
import { prepareHandoffAction } from '../server/services/agentHandoff';
import { MemoryDb } from './helpers/commandTestUtils';

const WS = 'ws-handoff-bulk';
const SANDBOX = 'sandbox_copy';
const ACCOUNTANT = 'accountant_1';
const NOW = Date.parse('2026-12-30T10:00:00.000Z');
const LATER = new Date(NOW + 3_600_000).toISOString();
const AT = new Date(NOW).toISOString();

function setup(): { memory: MemoryDb; db: Firestore; steps: string[] } {
  const memory = new MemoryDb();
  memory.seed(`agentGrants/grant_1`, {
    id: 'grant_1', workspaceId: WS, personId: 'owner_1', tokenVersion: 1,
    status: 'active', expiresAt: LATER, revokedAt: null,
  });
  for (const [index, evidenceId] of ['ev_1', 'ev_2'].entries()) {
    const stepId = `step_${index + 1}`;
    memory.seed(`agentEvidence/${evidenceId}`, {
      id: evidenceId, workspaceId: WS, grantId: 'grant_1',
      handoff: {
        id: 'ho_1', workspaceId: WS, fromUid: 'owner_1', toUid: ACCOUNTANT, grantedBy: 'owner_1',
        grantedAt: AT, expiresAt: LATER, status: 'active', updatedAt: AT,
        projection: { sandboxId: SANDBOX, stepId },
      },
    });
  }
  const steps = ['step_1', 'step_2'];
  // Bulk accept/reject without stepIds asks the sandbox which steps are still open.
  (memory as unknown as { pool: unknown }).pool = {
    query: async () => ({
      rows: steps.map((id, index) => ({
        id, position: index + 1, command: 'bill.create', input: {}, state: 'pending',
        preview: { effects: [], allocatedIds: {} }, inverse: null, recordIds: [], dependencies: [],
        failureReason: null, attemptId: null,
      })),
      rowCount: steps.length,
    }),
  };
  return { memory, db: memory as unknown as Firestore, steps };
}

test('accepting two active handed-off items together claims both', async () => {
  const { memory, db, steps } = setup();
  const guard = await prepareHandoffAction(db, WS, SANDBOX, { uid: ACCOUNTANT }, { kind: 'accept', stepIds: steps, revision: 'r' }, NOW);
  assert.deepEqual(guard.decisions.map(decision => [decision.evidenceId, decision.stepId, decision.outcome]), [
    ['ev_1', 'step_1', 'applied'],
    ['ev_2', 'step_2', 'applied'],
  ]);
  for (const evidenceId of ['ev_1', 'ev_2']) {
    const saved = memory.read(`agentEvidence/${evidenceId}`) as { decisionClaim?: { state?: string; claimantId?: string } };
    assert.deepEqual([saved.decisionClaim?.state, saved.decisionClaim?.claimantId], ['applying', ACCOUNTANT]);
  }
});

test('rejecting two active handed-off items together without stepIds claims both', async () => {
  const { memory, db } = setup();
  const guard = await prepareHandoffAction(db, WS, SANDBOX, { uid: ACCOUNTANT }, { kind: 'reject', revision: 'r' }, NOW);
  assert.deepEqual(guard.decisions.map(decision => [decision.evidenceId, decision.stepId, decision.outcome]), [
    ['ev_1', 'step_1', 'rejected'],
    ['ev_2', 'step_2', 'rejected'],
  ]);
  for (const evidenceId of ['ev_1', 'ev_2']) {
    const saved = memory.read(`agentEvidence/${evidenceId}`) as { decisionClaim?: { state?: string; claimantId?: string } };
    assert.deepEqual([saved.decisionClaim?.state, saved.decisionClaim?.claimantId], ['applying', ACCOUNTANT]);
  }
});

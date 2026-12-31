import test from 'node:test';
import assert from 'node:assert/strict';
import {
  authorizeView, buildAccessLogEntry, computeAccessEntryHash, emergencyRequestProblems, emergencyState,
  EMERGENCY_MINUTES, maskId, verifyAccessLogChain, type AccessLogEntry, type EmergencyGrant,
} from '../lib/floQuality/access';

const now = new Date('2026-12-20T12:00:00.000Z');
const request = {
  workspaceId: 'ws-1', ticket: 'SUP-42', reason: 'bug_investigation' as const,
  justification: 'The customer reported a wrong total and asked us to inspect this one execution.',
  minutes: 5 as const, authenticatedAt: '2026-12-20T11:58:00.000Z', aal: 'aal2',
};

const grant = (overrides: Partial<EmergencyGrant> = {}): EmergencyGrant => ({
  id: 'grant-1', workspaceId: 'ws-1', actorUid: 'admin-1', reason: 'bug_investigation', ticket: 'SUP-42',
  justification: request.justification, createdAt: '2026-12-20T11:59:00.000Z', expiresAt: '2026-12-20T12:04:00.000Z',
  minutes: 5, status: 'active', readOnly: true, exportsAllowed: false, mayEnableRecording: false, usedCount: 0,
  ...overrides,
});

test('emergency access needs a reason, a ticket, a justification, MFA, fresh sign-in and one of 5/15/30 minutes', () => {
  assert.deepEqual(emergencyRequestProblems(request, now), []);
  assert.deepEqual(EMERGENCY_MINUTES, [5, 15, 30]);
  const fields = (overrides: Partial<typeof request>) => emergencyRequestProblems({ ...request, ...overrides }, now).map(p => p.field);
  assert.deepEqual(fields({ aal: 'aal1' }), ['auth']);
  assert.deepEqual(fields({ authenticatedAt: '2026-12-20T11:40:00.000Z' }), ['auth']);
  assert.deepEqual(fields({ ticket: '' }), ['ticket']);
  assert.deepEqual(fields({ justification: 'too short' }), ['justification']);
  assert.deepEqual(fields({ minutes: 60 as never }), ['minutes']);
  assert.deepEqual(fields({ workspaceId: '' }), ['workspaceId']);
  assert.deepEqual(fields({ reason: 'because' as never }), ['reason']);
});

test('the grant expires on its own and can never enable recording or exports', () => {
  assert.equal(emergencyState(grant(), now), 'active');
  assert.equal(emergencyState(grant(), new Date('2026-12-20T12:04:01.000Z')), 'expired');
  const created = grant({ status: 'revoked' });
  assert.equal(emergencyState(created, now), 'revoked');
  assert.equal(grant().readOnly, true);
  assert.equal(grant().exportsAllowed, false);
  assert.equal(grant().mayEnableRecording, false);
});

test('the three access modes: metadata, the customer’s shared case, or one scoped resource', () => {
  assert.deepEqual(authorizeView({ mode: 'standard', workspaceId: 'ws-1' }), { allowed: true, mode: 'standard', data: 'metadata', reason: 'metadata_only' });
  assert.equal(authorizeView({ mode: 'shared_case', workspaceId: 'ws-1', executionId: 'e1', sharedExecutionIds: ['e1'] }).allowed, true);
  assert.equal(authorizeView({ mode: 'shared_case', workspaceId: 'ws-1', executionId: 'e2', sharedExecutionIds: ['e1'] }).reason, 'wrong_resource');
  assert.equal(authorizeView({ mode: 'emergency', workspaceId: 'ws-1', executionId: 'e1', grant: grant({ resource: 'e1' }), now }).allowed, true);
  assert.equal(authorizeView({ mode: 'emergency', workspaceId: 'ws-1', executionId: 'e2', grant: grant({ resource: 'e1' }), now }).reason, 'wrong_resource');
  assert.equal(authorizeView({ mode: 'emergency', workspaceId: 'ws-2', executionId: 'e1', grant: grant(), now }).reason, 'wrong_workspace');
  assert.equal(authorizeView({ mode: 'emergency', workspaceId: 'ws-1', executionId: 'e1', grant: grant(), now: new Date('2026-12-20T12:05:00.000Z') }).reason, 'expired');
  assert.equal(authorizeView({ mode: 'emergency', workspaceId: 'ws-1', executionId: 'e1', grant: null, now }).allowed, false);
});

test('every admin view is logged in a hash chain, and changing one line breaks the chain', () => {
  const first = buildAccessLogEntry({ id: 'a1', actorUid: 'admin-1', mode: 'standard', action: 'view_execution', workspaceId: 'ws-1', executionId: 'e1', purpose: 'quality review', at: '2026-12-20T12:00:00.000Z', prevHash: '' });
  const second = buildAccessLogEntry({ id: 'a2', actorUid: 'admin-1', mode: 'emergency', action: 'emergency_read', workspaceId: 'ws-1', executionId: 'e1', purpose: 'SUP-42', grantId: 'grant-1', at: '2026-12-20T12:01:00.000Z', prevHash: first.entryHash });
  assert.equal(first.prevHash, 'GENESIS');
  assert.equal(second.prevHash, first.entryHash);
  assert.deepEqual(verifyAccessLogChain([first, second]), { valid: true });

  const tampered: AccessLogEntry = { ...second, purpose: 'routine' };
  assert.deepEqual(verifyAccessLogChain([first, tampered]), { valid: false, brokenAtId: 'a2' });
  const removed = verifyAccessLogChain([{ ...first, prevHash: 'something-else' }]);
  assert.equal(removed.valid, false);
  assert.equal(computeAccessEntryHash({ ...first }), first.entryHash);
});

test('masked org and user ids stay correlatable but do not identify', () => {
  const masked = maskId('workspace-1234567890abcdef', 'org');
  assert.match(masked, /^org_wor…[0-9a-f]{8}$/);
  assert.notEqual(masked, maskId('workspace-1234567890abcdee', 'org'));
  assert.equal(maskId('', 'org'), 'org_unknown');
});

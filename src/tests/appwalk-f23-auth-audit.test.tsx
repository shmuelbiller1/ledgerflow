/**
 * AI #3: a real sign-in, an existing session resumed and a workspace opened are three different
 * audit actions; old USER_LOGIN rows stay readable in plain words (en/he/es).
 */
import './helpers/dom';
import test, { afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import type { Firestore } from '../server/db/pgFirestore';
import { recordAuthEvent } from '../server/services/authAuditService';
import { workspaceOpenAuditEvents, markFreshSignIn, clearAuthActivityMarks } from '../lib/authActivity';
import { partText } from '../lib/i18n/screenText';
import { AUDIT_TRAIL_TEXT } from '../lib/i18n/screens/auditTrailText';
import AuditTrail from '../components/forensics/AuditTrail';
import { setComponentWorkspace, markComponentCollectionsLoaded } from './helpers/componentFixtures';
import { getSupabase } from '../lib/db/client';

afterEach(async () => {
  cleanup();
  mock.restoreAll();
  clearAuthActivityMarks();
  getSupabase().realtime.disconnect();
  await getSupabase().auth.dispose();
});

test('recordAuthEvent writes USER_LOGIN, USER_SESSION_RESUMED and WORKSPACE_OPENED for the three cases', async () => {
  const writes: Array<{ col: string; data: Record<string, unknown> }> = [];
  let seq = 0;
  const fakeDb = {
    collection(col: string) {
      return {
        doc(explicitId?: string) {
          const id = explicitId || `${col}_${++seq}`;
          return {
            id,
            async get() {
              if (col === 'workspaces' && id === 'ws-1') return { exists: true, id: 'ws-1', data: () => ({ uid: 'owner-1', members: ['member-1'] }) };
              return { exists: false, id, data: () => undefined };
            },
            async set(data: Record<string, unknown>) { writes.push({ col, data: { ...data, id } }); },
          };
        },
      };
    },
  } as unknown as Firestore;
  for (const event of ['login', 'session_resumed', 'workspace_opened'] as const) {
    const id = await recordAuthEvent({ uid: 'member-1', email: 'member@example.test', event, workspaceId: 'ws-1', ip: '203.0.113.10', timestamp: '2026-12-30T10:00:00.000Z' }, fakeDb);
    assert.ok(id.startsWith('loginAudits_'));
  }
  const auditActions = writes.filter(w => w.col === 'auditLogs').map(w => w.data.action);
  assert.deepEqual(auditActions, ['USER_LOGIN', 'USER_SESSION_RESUMED', 'WORKSPACE_OPENED']);
  assert.deepEqual(writes.filter(w => w.col === 'loginAudits').map(w => w.data.event), ['login', 'session_resumed', 'workspace_opened']);
});

test('browser marks choose sign-in, session resumed and workspace opened for the right opens', () => {
  markFreshSignIn('member-1');
  assert.deepEqual(workspaceOpenAuditEvents('ws-1', 'member-1'), ['login', 'workspace_opened']);
  assert.deepEqual(workspaceOpenAuditEvents('ws-2', 'member-1'), ['workspace_opened']);
  assert.deepEqual(workspaceOpenAuditEvents('ws-1', 'member-1'), []);
  clearAuthActivityMarks();
  // an existing session (reload/new tab) has no fresh sign-in mark
  assert.deepEqual(workspaceOpenAuditEvents('ws-1', 'member-1'), ['session_resumed', 'workspace_opened']);
  assert.deepEqual(workspaceOpenAuditEvents('ws-2', 'member-1'), ['workspace_opened']);
});

test('old USER_LOGIN rows stay readable with the raw action, and the three labels exist in en, he and es', async () => {
  mock.method(HTMLElement.prototype, 'getBoundingClientRect', () => ({ x: 0, y: 0, top: 0, left: 0, right: 1200, bottom: 2000, width: 1200, height: 2000, toJSON: () => ({}) }));
  setComponentWorkspace('owner');
  markComponentCollectionsLoaded('auditLogs');
  const logs = [
    { id: 'old-1', uid: 'test-user', action: 'USER_LOGIN', entityType: 'auth', entityId: 'test-user', details: {}, timestamp: '2026-09-01T12:00:00.000Z', email: 'a@example.test' },
    { id: 'new-1', uid: 'test-user', action: 'USER_SESSION_RESUMED', entityType: 'auth', entityId: 'test-user', details: {}, timestamp: '2026-12-30T10:00:00.000Z', email: 'a@example.test' },
    { id: 'new-2', uid: 'test-user', action: 'WORKSPACE_OPENED', entityType: 'auth', entityId: 'test-user', details: {}, timestamp: '2026-12-30T10:01:00.000Z', email: 'a@example.test' },
  ];
  render(<AuditTrail auditLogs={logs as never} />);
  assert.ok(await screen.findByText('USER_LOGIN'), 'old row still shows its raw action');
  assert.ok(screen.getByText('USER_SESSION_RESUMED'));
  assert.ok(screen.getByText('WORKSPACE_OPENED'));
  assert.ok(screen.getByText('Signed in'), 'old row is named in plain words too');
  assert.ok(screen.getByText('Session resumed'));
  assert.ok(screen.getByText('Workspace opened'));
  assert.equal(partText(AUDIT_TRAIL_TEXT, 'en', 'trail.actionUserLogin', ''), 'Signed in');
  assert.equal(partText(AUDIT_TRAIL_TEXT, 'he', 'trail.actionUserLogin', ''), 'התחברות');
  assert.equal(partText(AUDIT_TRAIL_TEXT, 'es', 'trail.actionUserLogin', ''), 'Sesión iniciada');
});

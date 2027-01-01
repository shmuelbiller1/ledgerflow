/**
 * Follow-ups from the Appwalk audit: the payment keeps the stored contact balance in step with the
 * documents it settles, and the login audit tells a real sign-in from a resumed session and a workspace open.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { executeCommand } from '../server/utils/commandExecutor';
import { paymentReceiveCommand, paymentReceiveInput } from '../server/commands/payments';
import { recordAuthEvent } from '../server/services/authAuditService';
import type { Firestore } from '../server/db/firestore';
import { captureResponse, fakeRequest, MemoryDb, owner, runnerDependencies, seedBooks, SerialDb, workspaceId } from './helpers/commandTestUtils';
import { clearFreshSignIn, markFreshSignIn, sessionStartEvent } from '../areas/platform/domain/authSessionAudit';

test('recording a part payment refreshes the stored customer balance to match the open invoice', async () => {
  const db = new MemoryDb();
  seedBooks(db, workspaceId);
  const customerId = `${workspaceId}_c1`;
  db.seed(`customers/${customerId}`, {
    id: customerId, workspaceId, name: 'Bright Side Co', balanceCents: 10000,
  });
  db.seed('invoices/inv-part', {
    id: 'inv-part', workspaceId, customerId, customerName: 'Bright Side Co',
    number: 'INV-1', date: '2026-11-01', dueDate: '2026-11-30', status: 'sent',
    amountCents: 10000, totalAmountCents: 10000, amountPaidCents: 0, currency: 'USD',
    items: [{ id: 'line1', description: 'Work', quantity: 1, rateCents: 10000, amountCents: 10000, accountId: `${workspaceId}_sales` }],
    createdAt: '2026-11-01T10:00:00.000Z',
  });

  const input = paymentReceiveInput.parse({
    amountCents: 4000,
    paymentDate: '2026-11-15',
    cashAccountId: `${workspaceId}_cash`,
    paymentMethod: 'bank_transfer',
    customerId,
    entityName: 'Bright Side Co',
    allocations: [{ documentId: 'inv-part', documentType: 'invoice', amountCents: 4000 }],
  });
  const outcome = await executeCommand(
    fakeRequest(owner, { workspaceId, input }),
    captureResponse().response,
    { definition: paymentReceiveCommand, workspaceId, input },
    runnerDependencies(db),
  );
  assert.equal(outcome.ok, true, JSON.stringify(outcome));
  assert.equal(db.read('invoices/inv-part')?.amountPaidCents, 4000);
  assert.equal(db.read(`customers/${customerId}`)?.balanceCents, 6000, 'the stored balance drops by the part payment');
});

test('two payments for the same customer at once leave the stored balance matching both', async () => {
  const db = new SerialDb();
  seedBooks(db, workspaceId);
  const customerId = `${workspaceId}_c1`;
  db.seed(`customers/${customerId}`, { id: customerId, workspaceId, name: 'Bright Side Co', balanceCents: 20000 });
  for (const [id, number] of [['inv-a', 'INV-1'], ['inv-b', 'INV-2']] as const) {
    db.seed(`invoices/${id}`, {
      id, workspaceId, customerId, customerName: 'Bright Side Co', number, date: '2026-11-01', dueDate: '2026-11-30', status: 'sent',
      amountCents: 10000, totalAmountCents: 10000, amountPaidCents: 0, currency: 'USD',
      items: [{ id: `${id}-line`, description: 'Work', quantity: 1, rateCents: 10000, amountCents: 10000, accountId: `${workspaceId}_sales` }],
      createdAt: '2026-11-01T10:00:00.000Z',
    });
  }
  const move = (documentId: string, amountCents: number) => paymentReceiveInput.parse({
    amountCents, paymentDate: '2026-11-15', cashAccountId: `${workspaceId}_cash`, paymentMethod: 'bank_transfer',
    customerId, entityName: 'Bright Side Co', allocations: [{ documentId, documentType: 'invoice', amountCents }],
  });
  const inputA = move('inv-a', 4000);
  const inputB = move('inv-b', 6000);
  const pay = (input: typeof inputA) => executeCommand(
    fakeRequest(owner, { workspaceId, input }), captureResponse().response,
    { definition: paymentReceiveCommand, workspaceId, input }, runnerDependencies(db),
  );
  const [a, b] = await Promise.all([pay(inputA), pay(inputB)]);
  assert.equal(a.ok, true, JSON.stringify(a));
  assert.equal(b.ok, true, JSON.stringify(b));
  assert.equal(db.read('invoices/inv-a')?.amountPaidCents, 4000);
  assert.equal(db.read('invoices/inv-b')?.amountPaidCents, 6000);
  assert.equal(db.read(`customers/${customerId}`)?.balanceCents, 10000, 'both payments are in the stored balance, in one transaction');
});

test('the login audit records a real sign-in, a resumed session and a workspace open as three separate actions', async () => {
  const cases = [
    ['login', 'USER_LOGIN'],
    ['session_resumed', 'SESSION_RESUMED'],
    ['workspace_opened', 'WORKSPACE_OPENED'],
  ] as const;
  for (const [event, action] of cases) {
    const writes: Array<{ col: string; id: string; data: Record<string, unknown> }> = [];
    let seq = 0;
    const fakeDb = {
      collection(col: string) {
        return {
          doc(explicitId?: string) {
            const id = explicitId || `${col}_${++seq}`;
            return {
              id,
              async get() {
                if (col === 'workspaces' && id === 'ws-1') {
                  return { exists: true, id: 'ws-1', data: () => ({ uid: 'owner-1', members: ['member-1'] }) };
                }
                return { exists: false, id, data: () => undefined };
              },
              async set(data: Record<string, unknown>) {
                writes.push({ col, id, data });
              },
            };
          },
        };
      },
    } as unknown as Firestore;

    await recordAuthEvent({
      uid: 'member-1',
      email: 'member@example.test',
      event,
      workspaceId: 'ws-1',
      ip: '203.0.113.10',
      userAgent: 'TestAgent/1.0',
    }, fakeDb);

    const loginRow = writes.find(w => w.col === 'loginAudits');
    assert.equal(loginRow?.data.event, event, `${event} is kept in loginAudits`);
    const wsAuditRow = writes.find(w => w.col === 'auditLogs');
    assert.equal(wsAuditRow?.data.action, action, `${event} writes ${action}`);
  }
});

test('the tab session tells a real sign-in from a resumed session once per tab and ignores token refreshes', () => {
  const values = new Map<string, string>();
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
    removeItem: (key: string) => { values.delete(key); },
    clear: () => { values.clear(); },
  } as unknown as Storage;
  (globalThis as { sessionStorage?: Storage }).sessionStorage = storage;

  assert.equal(sessionStartEvent('u1', ''), 'session_resumed');
  assert.equal(sessionStartEvent('u1', ''), null, 'a token refresh in the same tab is not another event');

  markFreshSignIn();
  assert.equal(sessionStartEvent('u1', ''), 'login');
  assert.equal(sessionStartEvent('u1', ''), null);
  clearFreshSignIn();

  assert.equal(sessionStartEvent('u2', '?code=returned-from-google'), 'login');
  assert.equal(sessionStartEvent('u2', '?code=returned-from-google'), null);

  values.clear();
  markFreshSignIn();
  assert.equal(sessionStartEvent('u3', '?code=recovery&type=recovery'), 'session_resumed', 'a recovery link is not a new sign-in, even with the OAuth redirect marker');
  assert.equal(sessionStartEvent('u3', '?code=recovery&type=recovery'), null, 'the recovery reading is recorded only once');
});

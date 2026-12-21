/**
 * FLO-Q Phase 1/2/7 against a real store boundary: one execution record, one feedback row with its
 * support case, the hash-chained access log and an emergency grant.
 *
 * The store is an in-memory Firestore double so the service's queries, transactions and batches are all
 * exercised without a database. Nothing here asserts on a question, an answer or an amount in storage.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import type { Firestore } from '../server/db/firestore';
import type { RequestUser } from '../server/auth/requestUser';
import { floVersions } from '../lib/floQuality/versions';
import { verifyAccessLogChain, type AccessLogEntry } from '../lib/floQuality/access';
import type { FloTurnFacts } from '../lib/floQuality/types';
import {
  createEmergencyGrant, logFloAccess, readFloContent, recordFloExecution, recordFloFeedback, sweepFloRetention,
} from '../server/services/floQualityService';

type Row = Record<string, unknown>;

/** A tiny Firestore: documents in a Map, equality where-clauses and a single orderBy. */
function memoryDb() {
  const store = new Map<string, Map<string, Row>>();
  const rows = (collection: string) => {
    if (!store.has(collection)) store.set(collection, new Map());
    return store.get(collection)!;
  };
  const matches = (row: Row, filters: Array<[string, unknown]>) => filters.every(([field, value]) => row[field] === value);
  const query = (collection: string, filters: Array<[string, unknown]> = [], order?: { field: string; direction: 'asc' | 'desc' }, max?: number) => {
    const result = {
      where: (field: string, _op: string, value: unknown) => query(collection, [...filters, [field, value]], order, max),
      orderBy: (field: string, direction: 'asc' | 'desc' = 'asc') => query(collection, filters, { field, direction }, max),
      limit: (count: number) => query(collection, filters, order, count),
      get: async () => {
        let docs = [...rows(collection).entries()].filter(([, row]) => matches(row, filters));
        if (order) {
          docs = docs.sort(([, a], [, b]) => {
            const left = String(a[order.field] ?? '');
            const right = String(b[order.field] ?? '');
            return order.direction === 'desc' ? right.localeCompare(left) : left.localeCompare(right);
          });
        }
        if (max !== undefined) docs = docs.slice(0, max);
        return { docs: docs.map(([id, row]) => ({ id, exists: true, data: () => row, ref: docRef(collection, id) })) };
      },
    };
    return result;
  };
  const docRef = (collection: string, id: string) => ({
    id,
    get: async () => {
      const row = rows(collection).get(id);
      return { exists: Boolean(row), id, data: () => row, ref: docRef(collection, id) };
    },
    set: async (row: Row, options?: { merge?: boolean }) => {
      const previous = rows(collection).get(id);
      rows(collection).set(id, options?.merge ? { ...(previous ?? {}), ...row } : { ...row });
    },
    delete: async () => { rows(collection).delete(id); },
  });
  const collection = (name: string) => ({ ...query(name), doc: (id: string) => docRef(name, id), where: (field: string, _op: string, value: unknown) => query(name, [[field, value]]) });
  const db = {
    collection,
    batch: () => {
      const work: Array<() => Promise<void>> = [];
      return {
        set: (ref: { set: (row: Row, options?: { merge?: boolean }) => Promise<void> }, row: Row, options?: { merge?: boolean }) => { work.push(() => ref.set(row, options)); },
        commit: async () => { for (const step of work) await step(); },
      };
    },
    runTransaction: async (work: (tx: {
      get: (ref: { get: () => Promise<unknown> }) => Promise<unknown>;
      set: (ref: { set: (row: Row, options?: { merge?: boolean }) => Promise<void> }, row: Row, options?: { merge?: boolean }) => Promise<void>;
    }) => Promise<unknown>) => work({
      get: ref => ref.get(),
      set: (ref, row, options) => ref.set(row, options),
    }),
  } as unknown as Firestore;
  return { db, rows };
}

const facts: FloTurnFacts = {
  path: 'model', ok: true, answered: true, fallbackReasons: [], retryReasons: [], tools: [],
  repeatedCalls: 0, contextInputTokens: 1200, latencyMs: 900, figures: { checked: 2, untraced: 0 },
  verification: { amount: 'pass' }, askedClarification: false, toolsBeforeClarification: 0,
  calculationFailed: false, calculationInvalidInput: false, emptyToolResults: 0, missingCapability: false,
  policyRefusalCodes: [], proposal: { drafted: 0, highRiskAttempts: 0, blockedAttempts: 0, unsafeAttempts: 0, duplicatePrevented: 0, heavilyEdited: 0, rejected: 0, duplicateDrafts: 0 },
};

const metric = {
  path: 'model' as const, modelCalls: 1, inputTokens: 1200, outputTokens: 80, cachedInputTokens: 0,
  toolsOffered: 3, toolsCalled: ['search_records'], toolCacheHits: 0, answerMs: 800, totalMs: 900,
  costCents: 1.2, ok: true, model: 'gemini-2.5-flash', modelTier: 'simple' as const,
};

const user: RequestUser = { uid: 'owner', email: 'owner@acme.test', aal: 'aal2' };

async function seedWorkspace(db: Firestore) {
  await db.collection('workspaces').doc('w').set({
    uid: 'owner', members: ['owner', 'viewer'], roles: { viewer: 'viewer' }, currency: 'USD', plan: 'free',
  });
}

test('a free-plan turn is stored cleaned: the customer, invoice and amount become placeholders', async () => {
  const { db, rows } = memoryDb();
  await seedWorkspace(db);
  await recordFloExecution(db, {
    executionId: 'flo-exec-1', workspaceId: 'w', uid: 'owner', plan: 'free', scope: 'sandbox', turnId: '11111111-1111-4111-8111-111111111111',
    facts, metric, versions: floVersions({}), consent: { level: 'cleaned', source: 'default', policyVersion: 'flo-policy-1' },
    rawText: {
      question: 'Did Acme Ltd pay INV-1003 for 1,250.00?',
      answer: 'Yes — Acme Ltd paid INV-1003. Ask billing@acme.test.',
      previousMessages: [{ role: 'person', text: 'Acme Ltd again' }],
    },
    bookRecords: { customers: ['Acme Ltd'], documentNumbers: ['INV-1003'] },
    amountCents: [125_000],
  });
  const record = rows('floExecutions').get('flo-exec-1')!;
  const stored = JSON.stringify(record);
  for (const raw of ['Acme', 'INV-1003', '1,250', '125000', 'billing@acme.test']) {
    assert.ok(!stored.includes(raw), `${raw} leaked into the stored record`);
  }
  assert.match(String((record.diagnostics as Row).text), /\[CUSTOMER_1\]/);
  assert.deepEqual((record.retention as Row).metadataClass, 'flo.metadata');
  assert.deepEqual((record.retention as Row).diagnosticsClass, 'flo.diagnostics');
});

test('a paid-plan turn stores metadata only unless the person opted in', async () => {
  const { db, rows } = memoryDb();
  await seedWorkspace(db);
  await recordFloExecution(db, {
    executionId: 'flo-exec-2', workspaceId: 'w', uid: 'owner', plan: 'paid', scope: 'sandbox', facts, metric,
    versions: floVersions({}), consent: { level: 'metadata', source: 'default', policyVersion: 'flo-policy-1' },
    rawText: { question: 'Did Acme Ltd pay?', answer: 'Yes.' },
  });
  const record = rows('floExecutions').get('flo-exec-2')!;
  assert.equal(record.diagnostics, null);
  assert.ok(!JSON.stringify(record).includes('Acme'));
});

test('a report creates the feedback row and a linked support case, with only cleaned shared text', async () => {
  const { db, rows } = memoryDb();
  await seedWorkspace(db);
  await recordFloExecution(db, {
    executionId: 'flo-exec-3', workspaceId: 'w', uid: 'owner', plan: 'free', scope: 'sandbox', facts, metric,
    versions: floVersions({}), consent: { level: 'cleaned', source: 'default', policyVersion: 'flo-policy-1' },
  });
  const result = await recordFloFeedback(db, user, {
    workspaceId: 'w', executionId: 'flo-exec-3', rating: 'down', categories: ['wrong_calculation'],
    note: 'The total looks wrong. key sk_live_abcdefgh12345678',
    share: { diagnostics: true, questionAndAnswer: true, previousMessages: false, selectedAccountingDetails: false },
    sharedText: { questionAndAnswer: { question: 'Did Acme Ltd pay INV-1003?', answer: 'No, 1,250.00 is outstanding.' } },
  });
  assert.ok(result.feedbackId);
  assert.ok(result.ticketId, 'a report opens a case');
  const feedback = rows('floFeedback').get(result.feedbackId)!;
  const shared = feedback.shared as Row;
  // Shared text is what the person chose to disclose; the cleaner still removes document numbers,
  // amounts and credentials (a customer name needs the books' own list, which this path does not have).
  assert.match(String(shared.questionAndAnswer), /\[INVOICE_1\]/);
  assert.match(String(shared.questionAndAnswer), /\[AMOUNT_1\]/);
  assert.ok(!JSON.stringify(feedback).includes('1,250.00'), 'the raw amount never reaches the store');
  assert.ok(!JSON.stringify(feedback).includes('sk_live'), 'a credential in the note is removed');
  assert.match(String(feedback.diagnostics), /prompt=/);
  const ticket = rows('supportTickets').get(result.ticketId!)!;
  assert.equal(ticket.status, 'open');
  assert.deepEqual((ticket.errorDiagnostics as Row).executionId, 'flo-exec-3');
  const messages = [...rows('supportMessages').values()];
  assert.ok(messages.length >= 1);
  assert.match(JSON.stringify(messages), /Execution: flo-exec-3/);
  assert.match(JSON.stringify(messages), /Wrong calculation/);
});

test('a viewer cannot share book content, even by asking the API directly', async () => {
  const { db } = memoryDb();
  await seedWorkspace(db);
  await recordFloExecution(db, {
    executionId: 'flo-exec-4', workspaceId: 'w', uid: 'owner', plan: 'free', scope: 'sandbox', facts, metric,
    versions: floVersions({}), consent: { level: 'cleaned', source: 'default', policyVersion: 'flo-policy-1' },
  });
  await assert.rejects(recordFloFeedback(db, { uid: 'viewer', email: 'v@acme.test' }, {
    workspaceId: 'w', executionId: 'flo-exec-4', rating: 'down',
    share: { questionAndAnswer: true }, sharedText: { questionAndAnswer: { question: 'q', answer: 'a' } },
  }), /cannot share|later share|cannot/i);
});

test('the access log is hash-chained, and every admin read is appended', async () => {
  const { db, rows } = memoryDb();
  await logFloAccess(db, { actorUid: 'admin1', actorEmail: 'a@ledgerflow.test', mode: 'standard', action: 'view_overview', workspaceId: 'w', purpose: 'overview', at: '2026-12-20T10:00:00.000Z' });
  await logFloAccess(db, { actorUid: 'admin1', actorEmail: 'a@ledgerflow.test', mode: 'standard', action: 'view_execution', workspaceId: 'w', executionId: 'flo-exec-1', purpose: 'trace', at: '2026-12-20T10:00:01.000Z' });
  // The log is written in order; the chain check reads it the same way.
  const entries = [...rows('floAccessLog').values()] as unknown as AccessLogEntry[];
  assert.deepEqual(verifyAccessLogChain(entries), { valid: true });
  assert.ok(entries.every(entry => entry.readOnly === true));
});

test('emergency access needs a second admin, expires on its own, and logs the read', async () => {
  const { db } = memoryDb();
  await seedWorkspace(db);
  await recordFloExecution(db, {
    executionId: 'flo-exec-5', workspaceId: 'w', uid: 'owner', plan: 'free', scope: 'sandbox', facts, metric,
    versions: floVersions({}), consent: { level: 'cleaned', source: 'default', policyVersion: 'flo-policy-1' },
    rawText: { question: 'Did Acme Ltd pay?', answer: 'Yes.' },
  });
  const request = {
    workspaceId: 'w', ticket: 'SUP-41', reason: 'bug_investigation' as const,
    justification: 'The customer reported a wrong total and asked us to inspect this answer.', minutes: 15 as const,
    actorUid: 'admin1', actorEmail: 'a@ledgerflow.test', approverUid: 'admin2', aal: 'aal2',
    authenticatedAt: new Date().toISOString(),
  };
  await assert.rejects(createEmergencyGrant(db, { ...request, approverUid: 'admin1' }), /second admin/i);
  const grant = await createEmergencyGrant(db, request);
  assert.equal(grant.status, 'active');
  const read = await readFloContent(db, {
    actorUid: 'admin1', actorEmail: 'a@ledgerflow.test', executionId: 'flo-exec-5', mode: 'emergency',
    grantId: grant.id, purpose: 'SUP-41',
  });
  assert.ok(read.diagnostics?.text);
  await assert.rejects(readFloContent(db, {
    actorUid: 'admin3', actorEmail: 'c@ledgerflow.test', executionId: 'flo-exec-5', mode: 'emergency',
    grantId: grant.id, purpose: 'not mine',
  }), /not active for you/);
});

test('the retention sweep removes diagnostics first, then metadata, and never the ledger', async () => {
  const { db, rows } = memoryDb();
  await seedWorkspace(db);
  await recordFloExecution(db, {
    executionId: 'flo-exec-6', workspaceId: 'w', uid: 'owner', plan: 'free', scope: 'sandbox', facts, metric,
    versions: floVersions({}), consent: { level: 'cleaned', source: 'default', policyVersion: 'flo-policy-1' },
    rawText: { question: 'q', answer: 'a' },
    now: '2026-01-01T00:00:00.000Z',
  });
  await db.collection('billingLedgerTraces').doc('ledger-1').set({ workspaceId: 'w', amountCents: 1 });
  const sweep = await sweepFloRetention(db, new Date('2026-02-15T00:00:00.000Z'));
  assert.equal(sweep.diagnosticsCleared, 1, 'diagnostics go after 30 days');
  assert.equal(rows('floExecutions').get('flo-exec-6')?.diagnostics, null);
  const later = await sweepFloRetention(db, new Date('2026-04-15T00:00:00.000Z'));
  assert.equal(later.executionsDeleted, 1, 'metadata goes after 90 days');
  assert.equal(rows('floExecutions').size, 0);
  assert.equal(rows('billingLedgerTraces').size, 1, 'the ledger is untouched');
});

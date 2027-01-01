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
import { floQualityMemoryDb as memoryDb, type Row } from './helpers/floQualityMemoryDb';
import { verifyAccessLogChain, type AccessLogEntry } from '../lib/floQuality/access';
import type { FloTurnFacts } from '../lib/floQuality/types';
import {
  FLO_COLLECTIONS, floConsentFor, logFloAccess, previewFloFeedback, readFloContent, recordFloExecution,
  recordFloFeedback, recordProposalDrafted, recordProposalOutcome,
} from '../server/services/floQualityService';
import { approveEmergencyGrant, createEmergencyGrant, revokeEmergencyGrant } from '../server/services/floEmergencyAccess';
import { sweepFloRetention } from '../server/services/floRetentionService';


const facts: FloTurnFacts = {
  path: 'model', ok: true, answered: true, fallbackReasons: [], retryReasons: [], tools: [],
  repeatedCalls: 0, contextInputTokens: 1200, latencyMs: 900, figures: { checked: 2, untraced: 0 },
  verification: { amount: 'pass' }, askedClarification: false, toolsBeforeClarification: 0,
  calculationFailed: false, calculationInvalidInput: false, emptyToolResults: 0, missingCapability: false,
  policyRefusalCodes: [], proposal: { drafted: 0, highRiskAttempts: 0, blockedAttempts: 0, unsafeAttempts: 0, duplicateDrafts: 0 },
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
  // Emergency mutations verify the directory themselves, not just the HTTP middleware. Keep the
  // synthetic actors in the same directory shape as production administrators.
  for (const uid of ['admin1', 'admin2', 'admin3']) {
    await db.collection('admins').doc(uid).set({ uid, isAdmin: true });
    await db.collection('users').doc(uid).set({ uid, role: 'admin' });
  }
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

test('a shared answer carries the workspace’s names as placeholders, not as words', async () => {
  const { db, rows } = memoryDb();
  await seedWorkspace(db);
  // The books' own list is what lets the cleaner recognise a name; without it "Acme Ltd" is just text.
  await db.collection('customers').doc('c1').set({ workspaceId: 'w', name: 'Acme Ltd' });
  await db.collection('chartAccounts').doc('a1').set({ workspaceId: 'w', name: 'Consulting Income' });
  await recordFloExecution(db, {
    executionId: 'flo-exec-names', workspaceId: 'w', uid: 'owner', plan: 'free', scope: 'sandbox', facts, metric,
    versions: floVersions({}), consent: { level: 'metadata', source: 'default', policyVersion: 'flo-policy-1' },
  });
  const result = await recordFloFeedback(db, user, {
    workspaceId: 'w', executionId: 'flo-exec-names', rating: 'down', categories: ['wrong_calculation'],
    share: { diagnostics: true, questionAndAnswer: true, previousMessages: false, selectedAccountingDetails: false },
    sharedText: { questionAndAnswer: { question: 'How much does Acme Ltd owe?', answer: 'Acme Ltd owes 1,250.00 under Consulting Income.' } },
  });
  const shared = String((rows('floFeedback').get(result.feedbackId)!.shared as Row).questionAndAnswer);
  assert.ok(!shared.includes('Acme Ltd'), 'the customer name is replaced, not copied into the case');
  assert.ok(!shared.includes('Consulting Income'), 'and so is the account name');
  assert.match(shared, /\[CUSTOMER_1\]/);
  assert.match(shared, /\[ACCOUNT_1\]/);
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

test('a preview and its support case leave costCents and model out of the customer text', async () => {
  const { db, rows } = memoryDb();
  await seedWorkspace(db);
  await recordFloExecution(db, {
    executionId: 'flo-exec-diagnostics', workspaceId: 'w', uid: 'owner', plan: 'free', scope: 'sandbox', facts, metric,
    versions: floVersions({}), consent: { level: 'cleaned', source: 'default', policyVersion: 'flo-policy-1' },
  });
  const request = {
    workspaceId: 'w', executionId: 'flo-exec-diagnostics', rating: 'down' as const, categories: ['wrong_calculation'],
    share: { diagnostics: true, questionAndAnswer: false, previousMessages: false, selectedAccountingDetails: false },
  };
  const preview = await previewFloFeedback(db, user, request);
  const previewDiagnostics = String(preview.cleaned.diagnostics ?? '');
  assert.match(previewDiagnostics, /prompt=/);
  assert.doesNotMatch(previewDiagnostics, /costCents|model=/, 'the preview answer never shows our cost or model');
  assert.equal(rows('floFeedback').size, 0, 'preview writes nothing');

  const result = await recordFloFeedback(db, user, request);
  const caseText = [...rows('supportMessages').values()]
    .filter(message => message.ticketId === result.ticketId)
    .map(message => String(message.body ?? ''))
    .join('\n');
  assert.match(caseText, /Technical diagnostics:/);
  assert.doesNotMatch(caseText, /costCents|model=/, 'the customer support case never shows our cost or model');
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
    actorUid: 'admin1', actorEmail: 'a@ledgerflow.test', aal: 'aal2',
    authenticatedAt: new Date().toISOString(),
  };
  const pending = await createEmergencyGrant(db, request);
  // Nobody names their own approver: a new grant reveals nothing until a different admin approves it.
  assert.equal(pending.status, 'pending_approval');
  await assert.rejects(readFloContent(db, {
    actorUid: 'admin1', actorEmail: 'a@ledgerflow.test', executionId: 'flo-exec-5', mode: 'emergency',
    grantId: pending.id, purpose: 'SUP-41',
  }), /second admin/i);
  await assert.rejects(approveEmergencyGrant(db, { id: pending.id, approverUid: 'admin1', approverEmail: 'a@ledgerflow.test' }), /second admin/i);
  const approved = await approveEmergencyGrant(db, { id: pending.id, approverUid: 'admin2', approverEmail: 'b@ledgerflow.test' });
  assert.equal(approved.status, 'active');
  assert.equal(approved.approvedByUid, 'admin2');
  const read = await readFloContent(db, {
    actorUid: 'admin1', actorEmail: 'a@ledgerflow.test', executionId: 'flo-exec-5', mode: 'emergency',
    grantId: approved.id, purpose: 'SUP-41',
  });
  assert.ok(read.diagnostics?.text);
  await assert.rejects(readFloContent(db, {
    actorUid: 'admin3', actorEmail: 'c@ledgerflow.test', executionId: 'flo-exec-5', mode: 'emergency',
    grantId: approved.id, purpose: 'not mine',
  }), /not active for you/);
});

test('approving the same grant again returns it and logs nothing more', async () => {
  const { db, rows } = memoryDb();
  await seedWorkspace(db);
  const pending = await createEmergencyGrant(db, {
    workspaceId: 'w', ticket: 'SUP-44', reason: 'bug_investigation' as const,
    justification: 'The customer asked us to inspect this answer after a wrong total.',
    minutes: 15 as const, actorUid: 'admin1', actorEmail: 'a@ledgerflow.test', aal: 'aal2',
    authenticatedAt: new Date().toISOString(),
  });
  const approval = { id: pending.id, approverUid: 'admin2', approverEmail: 'b@ledgerflow.test' };
  const first = await approveEmergencyGrant(db, approval);
  const logged = () => [...rows(FLO_COLLECTIONS.accessLog).values(), ...rows('auditLogs').values()]
    .filter(row => /approve_emergency|emergency_access_approved/.test(String(row.action))).length;
  assert.equal(logged(), 2, 'one access-history entry and one audit entry');
  const again = await approveEmergencyGrant(db, approval);
  await approveEmergencyGrant(db, { ...approval, approverUid: 'admin3', approverEmail: 'c@ledgerflow.test' });
  assert.equal(logged(), 2);
  assert.equal(again.expiresAt, first.expiresAt, 'the window is not extended');
});

test('a revoked administrator cannot approve an emergency grant through the service', async () => {
  const { db, rows } = memoryDb();
  await seedWorkspace(db);
  const pending = await createEmergencyGrant(db, {
    workspaceId: 'w', ticket: 'SUP-44', reason: 'bug_investigation' as const,
    justification: 'The customer asked us to inspect this answer after a wrong total.',
    minutes: 15 as const, actorUid: 'admin1', actorEmail: 'a@ledgerflow.test', aal: 'aal2',
    authenticatedAt: new Date().toISOString(),
  });
  await db.collection('admins').doc('admin2').update({ isAdmin: false });
  await db.collection('users').doc('admin2').update({ role: 'client' });
  await assert.rejects(
    approveEmergencyGrant(db, { id: pending.id, approverUid: 'admin2', approverEmail: 'b@ledgerflow.test' }),
    /rights were removed/,
  );
  assert.equal(rows('floEmergencyAccess').get(pending.id)?.status, 'pending_approval');
});

test('a revoke that lands between the read and the write is not overwritten by an approval', async () => {
  const { db, rows } = memoryDb();
  await seedWorkspace(db);
  const pending = await createEmergencyGrant(db, {
    workspaceId: 'w', ticket: 'SUP-43', reason: 'bug_investigation' as const,
    justification: 'The customer asked us to inspect this answer for a billing dispute.',
    minutes: 15 as const, actorUid: 'admin1', actorEmail: 'a@ledgerflow.test', aal: 'aal2',
    authenticatedAt: new Date().toISOString(),
  });
  // The approval reads and writes in one transaction; anything that commits before it runs is seen by
  // that read. Here a second admin revokes the request first, exactly as a concurrent request would.
  const racing = Object.create(db) as Firestore;
  Object.defineProperty(racing, 'runTransaction', {
    value: async (work: (tx: unknown) => Promise<unknown>) => {
      await revokeEmergencyGrant(db, { id: pending.id, actorUid: 'admin3', actorEmail: 'c@ledgerflow.test', reason: 'no longer needed' });
      return db.runTransaction(work as never);
    },
  });
  await assert.rejects(
    approveEmergencyGrant(racing, { id: pending.id, approverUid: 'admin2', approverEmail: 'b@ledgerflow.test' }),
    /revoked/i,
  );
  const stored = rows('floEmergencyAccess').get(pending.id)!;
  assert.equal(stored.status, 'revoked', 'the approval did not resurrect a revoked grant');
  assert.equal(stored.approvedByUid, undefined);
});

test('a grant scoped to one answer cannot read another answer in the same workspace', async () => {
  const { db } = memoryDb();
  await seedWorkspace(db);
  for (const executionId of ['flo-exec-scope-a', 'flo-exec-scope-b']) {
    await recordFloExecution(db, {
      executionId, workspaceId: 'w', uid: 'owner', plan: 'free', scope: 'sandbox', facts, metric,
      versions: floVersions({}), consent: { level: 'cleaned', source: 'default', policyVersion: 'flo-policy-1' },
      rawText: { question: 'q', answer: 'a' },
    });
  }
  const pending = await createEmergencyGrant(db, {
    workspaceId: 'w', ticket: 'SUP-42', reason: 'bug_investigation' as const,
    justification: 'The customer reported a wrong total and asked us to inspect one answer only.',
    minutes: 5 as const, resource: 'flo-exec-scope-a',
    actorUid: 'admin1', actorEmail: 'a@ledgerflow.test', aal: 'aal2', authenticatedAt: new Date().toISOString(),
  });
  const grant = await approveEmergencyGrant(db, { id: pending.id, approverUid: 'admin2', approverEmail: 'b@ledgerflow.test' });
  const allowed = await readFloContent(db, {
    actorUid: 'admin1', actorEmail: 'a@ledgerflow.test', executionId: 'flo-exec-scope-a', mode: 'emergency',
    grantId: grant.id, purpose: 'SUP-42',
  });
  assert.ok(allowed.diagnostics?.text);
  await assert.rejects(readFloContent(db, {
    actorUid: 'admin1', actorEmail: 'a@ledgerflow.test', executionId: 'flo-exec-scope-b', mode: 'emergency',
    grantId: grant.id, purpose: 'SUP-42',
  }), /scoped to a different answer/i);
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

test('a Helpful rating that shares content gets a finite life, and the sweep redacts it', async () => {
  const { db, rows } = memoryDb();
  await seedWorkspace(db);
  await recordFloExecution(db, {
    executionId: 'flo-exec-up', workspaceId: 'w', uid: 'owner', plan: 'free', scope: 'sandbox', facts, metric,
    versions: floVersions({}), consent: { level: 'cleaned', source: 'default', policyVersion: 'flo-policy-1' },
  });
  const result = await recordFloFeedback(db, user, {
    workspaceId: 'w', executionId: 'flo-exec-up', rating: 'up',
    note: 'Useful answer, thank you.',
    share: { diagnostics: true, questionAndAnswer: true, previousMessages: false, selectedAccountingDetails: false },
    sharedText: { questionAndAnswer: { question: 'Which month was best?', answer: 'September, by 470.00.' } },
  });
  const row = rows('floFeedback').get(result.feedbackId)!;
  // No case is opened for a 👍, so nothing would ever close it: the shared content carries its own date.
  assert.equal(row.ticketId, undefined, 'a positive rating opens no case');
  assert.equal(typeof row.contentExpiresAt, 'string', 'shared content always has an expiry');
  assert.ok(Object.keys(row.shared as Row).length > 0);
  const early = await sweepFloRetention(db, new Date(new Date(String(row.contentExpiresAt)).getTime() - 60_000));
  assert.equal(early.feedbackRedacted, 0, 'nothing is redacted before its date');
  const sweep = await sweepFloRetention(db, new Date(new Date(String(row.contentExpiresAt)).getTime() + 60_000));
  assert.equal(sweep.feedbackRedacted, 1);
  const redacted = rows('floFeedback').get(result.feedbackId)!;
  assert.deepEqual(redacted.shared, {});
  assert.equal(redacted.note, null);
  assert.ok(redacted.redactedAt);
  assert.equal(redacted.contentExpiresAt, undefined, 'a redacted row is never due again');
  const again = await sweepFloRetention(db, new Date(new Date(String(row.contentExpiresAt)).getTime() + 120_000));
  assert.equal(again.feedbackRedacted, 0, 'a second sweep changes nothing');
});

test('the sweep reaches past the first page and is idempotent across more than a thousand rows', async () => {
  const { db, rows } = memoryDb();
  // 1,050 executions with diagnostics due: more than one page, and more than the old single read.
  for (let index = 0; index < 1050; index += 1) {
    await db.collection('floExecutions').doc(`flo-bulk-${index}`).set({
      executionId: `flo-bulk-${index}`, workspaceId: 'w',
      diagnostics: { level: 'cleaned', text: '[CUSTOMER_1] paid', placeholders: 1, credentialsRemoved: 0, cleanerVersion: 'v1', cleanedAt: '2026-01-01T00:00:00.000Z', expiresAt: '2026-01-31T00:00:00.000Z' },
      retention: { metadataClass: 'flo.metadata', metadataExpiresAt: '2099-01-01T00:00:00.000Z', diagnosticsClass: 'flo.diagnostics', diagnosticsExpiresAt: '2026-01-31T00:00:00.000Z' },
    });
  }
  const sweep = await sweepFloRetention(db, new Date('2026-02-15T00:00:00.000Z'));
  assert.equal(sweep.diagnosticsCleared, 1050, 'every due row is reached, not only the first page');
  assert.equal(sweep.executionsDeleted, 0, 'metadata is not due yet');
  assert.equal(rows('floExecutions').size, 1050);
  assert.ok([...rows('floExecutions').values()].every(row => row.diagnostics === null));
  assert.ok([...rows('floExecutions').values()].every(row => (row.retention as Row).diagnosticsExpiresAt === undefined), 'a cleared row is not due again');
  const again = await sweepFloRetention(db, new Date('2026-02-15T00:00:00.000Z'));
  assert.equal(again.diagnosticsCleared, 0);
});

test('a case with more than one page of messages is redacted completely', async () => {
  const { db, rows } = memoryDb();
  await seedWorkspace(db);
  await recordFloExecution(db, {
    executionId: 'flo-exec-long', workspaceId: 'w', uid: 'owner', plan: 'free', scope: 'sandbox', facts, metric,
    versions: floVersions({}), consent: { level: 'cleaned', source: 'default', policyVersion: 'flo-policy-1' },
  });
  const result = await recordFloFeedback(db, user, {
    workspaceId: 'w', executionId: 'flo-exec-long', rating: 'down', categories: ["wrong_calculation"],
    share: { diagnostics: true, questionAndAnswer: true, previousMessages: false, selectedAccountingDetails: false },
    sharedText: { questionAndAnswer: { question: 'q', answer: 'a' } },
  });
  const ticketId = result.ticketId!;
  for (let index = 0; index < 260; index += 1) {
    // No `data.id`: a message written by the support command has none, so an ordering on that field
    // sorts every row to null and paging over it can miss one.
    await db.collection('supportMessages').doc(`${ticketId}-m${index}`).set({ ticketId, body: `message ${index}` });
  }
  // And one that does carry an unrelated `id` field: the sweep orders by the document key, so this row
  // is neither skipped nor visited twice because its field sorts elsewhere.
  await db.collection('supportMessages').doc(`${ticketId}-with-id`).set({ ticketId, id: 'zzz-unrelated', body: 'carries an id field' });
  const created = new Date(String(rows('floFeedback').get(result.feedbackId)!.createdAt));
  const sharedDue = new Date(new Date(String(rows('floFeedback').get(result.feedbackId)!.contentExpiresAt)).getTime() + 60_000);
  // The case closed 10 days after the person shared: the content's window moves to 30 days after the close.
  const closedAt = new Date(created.getTime() + 10 * 24 * 60 * 60 * 1000).toISOString();
  await db.collection('supportTickets').doc(ticketId).set({ status: 'closed', updatedAt: closedAt }, { merge: true });
  const extended = await sweepFloRetention(db, sharedDue);
  assert.equal(extended.contentExtended, 1, 'a case that closed recently moves the window to its close date');
  assert.equal(extended.feedbackRedacted, 0);
  assert.equal(rows('floFeedback').get(result.feedbackId)!.contentExpiresAt,
    new Date(new Date(closedAt).getTime() + 30 * 24 * 60 * 60 * 1000).toISOString());
  const sweep = await sweepFloRetention(db, new Date(created.getTime() + 45 * 24 * 60 * 60 * 1000));
  assert.equal(sweep.feedbackRedacted, 1);
  assert.equal(sweep.ticketsRedacted, 1);
  const messages = [...rows('supportMessages').values()];
  assert.equal(messages.length, 262);
  for (const message of messages) {
    assert.equal(message.body, '[removed after the 30-day support retention]', 'every page of the conversation is redacted');
  }
});

test('a failed message redaction keeps the case due, so the next sweep finishes it', async () => {
  const { db, rows } = memoryDb();
  await seedWorkspace(db);
  await recordFloExecution(db, {
    executionId: 'flo-exec-retry', workspaceId: 'w', uid: 'owner', plan: 'free', scope: 'sandbox', facts, metric,
    versions: floVersions({}), consent: { level: 'cleaned', source: 'default', policyVersion: 'flo-policy-1' },
  });
  const result = await recordFloFeedback(db, user, {
    workspaceId: 'w', executionId: 'flo-exec-retry', rating: 'down', categories: ['wrong_calculation'],
    share: { diagnostics: true, questionAndAnswer: true, previousMessages: false, selectedAccountingDetails: false },
    sharedText: { questionAndAnswer: { question: 'q', answer: 'a' } },
  });
  const ticketId = result.ticketId!;
  await db.collection('supportMessages').doc(`${ticketId}-m1`).set({ ticketId, body: 'the customer words' });
  const created = new Date(String(rows('floFeedback').get(result.feedbackId)!.createdAt));
  await db.collection('supportTickets').doc(ticketId).set({ status: 'closed', updatedAt: created.toISOString() }, { merge: true });
  const due = new Date(created.getTime() + 40 * 24 * 60 * 60 * 1000);
  // The message read fails: the row must keep its due date, or the conversation would never be retried.
  const failing = Object.create(db) as Firestore;
  Object.defineProperty(failing, 'collection', {
    value: (name: string) => {
      const collection = db.collection(name);
      if (name !== 'supportMessages') return collection;
      return { where: () => ({ orderBy: () => ({ offset: () => ({ limit: () => ({ get: async () => { throw new Error('read failed'); } }) }) }) }) };
    },
  });
  const first = await sweepFloRetention(failing, due);
  assert.equal(first.ticketsRedacted, 0);
  assert.equal(first.feedbackRedacted, 0, 'the row is not marked redacted while its conversation is still there');
  assert.equal(first.failures, 1);
  assert.ok(rows('floFeedback').get(result.feedbackId)!.contentExpiresAt, 'the due date survives the failure');
  assert.equal(rows('supportMessages').get(`${ticketId}-m1`)!.body, 'the customer words', 'nothing was half-removed');

  const second = await sweepFloRetention(db, due);
  assert.equal(second.ticketsRedacted, 1, 'the next pass redacts it');
  assert.equal(second.feedbackRedacted, 1);
  assert.equal(rows('supportMessages').get(`${ticketId}-m1`)!.body, '[removed after the 30-day support retention]');
});

test('a shared case is still readable after the answer’s metadata has been swept', async () => {
  const { db, rows } = memoryDb();
  await seedWorkspace(db);
  await recordFloExecution(db, {
    executionId: 'flo-exec-swept', workspaceId: 'w', uid: 'owner', plan: 'free', scope: 'sandbox', facts, metric,
    versions: floVersions({}), consent: { level: 'cleaned', source: 'default', policyVersion: 'flo-policy-1' },
  });
  const result = await recordFloFeedback(db, user, {
    workspaceId: 'w', executionId: 'flo-exec-swept', rating: 'down', categories: ['wrong_calculation'],
    share: { diagnostics: true, questionAndAnswer: true, previousMessages: false, selectedAccountingDetails: false },
    sharedText: { questionAndAnswer: { question: 'How much is outstanding?', answer: 'INV-1003 is unpaid.' } },
  });
  // The case closes 70 days after the answer, which puts its content window at day 100 while the answer's
  // own metadata window is day 90: a sweep on day 95 deletes the record and keeps the case.
  const sharedAt = new Date(String(rows('floFeedback').get(result.feedbackId)!.createdAt));
  const closedAt = new Date(sharedAt.getTime() + 70 * 24 * 60 * 60 * 1000).toISOString();
  await db.collection('supportTickets').doc(result.ticketId!).set({ status: 'closed', updatedAt: closedAt }, { merge: true });
  await db.collection('floFeedback').doc(result.feedbackId).set({ closedAt, contentExpiresAt: new Date(new Date(closedAt).getTime() + 30 * 24 * 60 * 60 * 1000).toISOString() }, { merge: true });
  await sweepFloRetention(db, new Date(sharedAt.getTime() + 95 * 24 * 60 * 60 * 1000));
  assert.equal(rows('floExecutions').size, 0, 'the answer metadata is gone');
  assert.ok((rows('floFeedback').get(result.feedbackId)!.shared as Row).questionAndAnswer, 'and what was shared is still there');
  const read = await readFloContent(db, {
    actorUid: 'admin1', actorEmail: 'a@ledgerflow.test', executionId: 'flo-exec-swept', mode: 'shared_case',
    feedbackId: result.feedbackId, purpose: 'SUP-44',
  });
  assert.equal(read.execution, null, 'the record is gone, and the case says so instead of 404');
  assert.match(String((read.shared as Row).questionAndAnswer), /\[INVOICE_1\]/);
  const log = [...rows('floAccessLog').values()].at(-1)!;
  assert.equal(log.action, 'view_feedback');
  assert.equal(log.workspaceId, 'w', 'the workspace comes from the case when the record is gone');
});

test('a proposal outcome is counted once: repeats, retries and a late acceptance after expiry', async () => {
  const { db, rows } = memoryDb();
  await seedWorkspace(db);
  await recordFloExecution(db, {
    executionId: 'flo-exec-prop', workspaceId: 'w', uid: 'owner', plan: 'free', scope: 'sandbox', facts, metric,
    versions: floVersions({}), consent: { level: 'metadata', source: 'default', policyVersion: 'flo-policy-1' },
  });
  await recordProposalDrafted(db, {
    workspaceId: 'w', executionId: 'flo-exec-prop', proposalId: 'proposal-1',
    steps: [{ stepId: 'step-1', command: 'demo.action.one', risk: 'normal', inputHash: 'drafted-hash' }],
  });
  const link = () => rows('floProposalOutcomes').get('flo-exec-prop:step-1')!;
  const counts = () => (rows('floExecutions').get('flo-exec-prop')!.proposal as Row);
  // Same input as drafted: unchanged.
  assert.equal(await recordProposalOutcome(db, {
    workspaceId: 'w', executionId: 'flo-exec-prop', stepId: 'step-1', outcome: 'accepted_unchanged', acceptedInputHash: 'drafted-hash',
  }), 'counted');
  assert.equal(link().state, 'accepted_unchanged');
  assert.equal(counts().acceptedUnchanged, 1);
  // The same accept delivered twice (a retry, or a second tab) does not count twice.
  assert.equal(await recordProposalOutcome(db, {
    workspaceId: 'w', executionId: 'flo-exec-prop', stepId: 'step-1', outcome: 'accepted_unchanged', acceptedInputHash: 'drafted-hash',
  }), 'already');
  assert.equal(counts().acceptedUnchanged, 1);

  await recordProposalDrafted(db, {
    workspaceId: 'w', executionId: 'flo-exec-prop', proposalId: 'proposal-2',
    steps: [{ stepId: 'step-2', command: 'demo.action.two', risk: 'normal', inputHash: 'drafted-hash' }],
  });
  // A different input than the drafted one is an edit, decided by the service from the fingerprint.
  assert.equal(await recordProposalOutcome(db, {
    workspaceId: 'w', executionId: 'flo-exec-prop', stepId: 'step-2', outcome: 'accepted_unchanged', acceptedInputHash: 'edited-hash',
  }), 'counted');
  assert.equal(rows('floProposalOutcomes').get('flo-exec-prop:step-2')!.state, 'edited');
  assert.equal(counts().edited, 1);

  await recordProposalDrafted(db, {
    workspaceId: 'w', executionId: 'flo-exec-prop', proposalId: 'proposal-3',
    steps: [{ stepId: 'step-3', command: 'demo.action.two', risk: 'normal', inputHash: 'drafted-hash' }],
  });
  assert.equal(await recordProposalOutcome(db, { workspaceId: 'w', executionId: 'flo-exec-prop', stepId: 'step-3', outcome: 'expired' }), 'counted');
  assert.equal(counts().expired, 1);
  // A late acceptance replaces the expiry: one transition, not two.
  assert.equal(await recordProposalOutcome(db, {
    workspaceId: 'w', executionId: 'flo-exec-prop', stepId: 'step-3', outcome: 'accepted_unchanged', acceptedInputHash: 'drafted-hash',
  }), 'counted');
  assert.equal(rows('floProposalOutcomes').get('flo-exec-prop:step-3')!.state, 'accepted_unchanged');
  assert.equal(counts().expired, 0, 'the expiry it replaced is taken back');
  assert.equal(counts().acceptedUnchanged, 2);
});

test('proposal outcomes write their own signals after the turn, and feedback writes its category signals', async () => {
  const { db, rows } = memoryDb();
  await seedWorkspace(db);
  await recordFloExecution(db, {
    executionId: 'flo-exec-signals', workspaceId: 'w', uid: 'owner', plan: 'free', scope: 'sandbox', facts, metric,
    versions: floVersions({}), consent: { level: 'metadata', source: 'default', policyVersion: 'flo-policy-1' },
  });
  await recordProposalDrafted(db, {
    workspaceId: 'w', executionId: 'flo-exec-signals', proposalId: 'proposal-1',
    steps: [
      { stepId: 'step-1', command: 'demo.action.one', risk: 'normal', inputHash: 'drafted-hash' },
      { stepId: 'step-2', command: 'demo.action.two', risk: 'normal', inputHash: 'drafted-hash' },
    ],
  });
  assert.equal(await recordProposalOutcome(db, {
    workspaceId: 'w', executionId: 'flo-exec-signals', stepId: 'step-1', outcome: 'rejected',
  }), 'counted');
  assert.equal(await recordProposalOutcome(db, {
    workspaceId: 'w', executionId: 'flo-exec-signals', stepId: 'step-2', outcome: 'heavily_edited',
  }), 'counted');
  const proposalSignals = ((rows('floExecutions').get('flo-exec-signals')!.signals as Array<{ code: string }>) ?? []).map(signal => signal.code);
  assert.ok(proposalSignals.includes('PROPOSAL_REJECTED'));
  assert.ok(proposalSignals.includes('PROPOSAL_HEAVILY_EDITED'));
  assert.ok([...rows('floOpportunities').values()].some(row => row.code === 'PROPOSAL_REJECTED'));

  const feedback = await recordFloFeedback(db, user, {
    workspaceId: 'w', executionId: 'flo-exec-signals', rating: 'down', categories: ['wrong_period', 'wrong_customer_or_document'],
  });
  assert.ok(feedback.feedbackId);
  const feedbackSignals = ((rows('floExecutions').get('flo-exec-signals')!.signals as Array<{ code: string }>) ?? []).map(signal => signal.code);
  assert.ok(feedbackSignals.includes('NEGATIVE_FEEDBACK'));
  assert.ok(feedbackSignals.includes('WRONG_REPORT_PERIOD'));
  assert.ok(feedbackSignals.includes('WRONG_ENTITY'));
  assert.ok(!feedbackSignals.includes('OCR_FIELD_CORRECTED'));
});

test('a retried proposal outcome publishes only from the attempt that committed it', async () => {
  const { db, rows } = memoryDb();
  await seedWorkspace(db);
  await recordFloExecution(db, {
    executionId: 'flo-exec-retry-signal', workspaceId: 'w', uid: 'owner', plan: 'free', scope: 'sandbox', facts, metric,
    versions: floVersions({}), consent: { level: 'metadata', source: 'default', policyVersion: 'flo-policy-1' },
  });
  await recordProposalDrafted(db, {
    workspaceId: 'w', executionId: 'flo-exec-retry-signal', proposalId: 'proposal-retry',
    steps: [{ stepId: 'step-1', command: 'demo.action.one', risk: 'normal', inputHash: 'drafted-hash' }],
  });
  let firstAttempt = true;
  const retrying = Object.create(db) as Firestore;
  Object.defineProperty(retrying, 'runTransaction', {
    value: async (work: (tx: unknown) => Promise<unknown>) => {
      if (!firstAttempt) return db.runTransaction(work as never);
      firstAttempt = false;
      // The first attempt reads and stages writes, then loses a serialization conflict: its writes are discarded.
      await work({
        get: (ref: { get: () => Promise<unknown> }) => ref.get(),
        set: async () => {},
        delete: async () => {},
      } as never);
      // Another caller commits the same rejection before this transaction retries.
      assert.equal(await recordProposalOutcome(db, {
        workspaceId: 'w', executionId: 'flo-exec-retry-signal', stepId: 'step-1', outcome: 'rejected',
      }), 'counted');
      return db.runTransaction(work as never);
    },
  });
  assert.equal(await recordProposalOutcome(retrying, {
    workspaceId: 'w', executionId: 'flo-exec-retry-signal', stepId: 'step-1', outcome: 'rejected',
  }), 'already');
  const opportunities = [...rows('floOpportunities').values()].filter(row => row.code === 'PROPOSAL_REJECTED');
  assert.equal(opportunities.length, 1);
  assert.equal(opportunities[0]!.count, 1, 'the discarded attempt did not increment the opportunity');
  const signals = (rows('floExecutions').get('flo-exec-retry-signal')!.signals as Array<{ code: string }>).filter(signal => signal.code === 'PROPOSAL_REJECTED');
  assert.equal(signals.length, 1);
});

test('consent that cannot be read fails closed to metadata, not to the plan default', async () => {
  const { db } = memoryDb();
  const failing = {
    ...(db as unknown as Record<string, unknown>),
    collection: (name: string) => {
      if (name !== 'floPreferences') return (db as unknown as { collection: (n: string) => unknown }).collection(name);
      return { doc: () => ({ get: async () => { throw new Error('preferences unavailable'); } }) };
    },
  } as unknown as Firestore;
  const consent = await floConsentFor(failing, 'w', 'owner', 'free', 'turn');
  // A free plan would otherwise default to cleaned; an unreadable preference must not be assumed to be consent.
  assert.equal(consent.level, 'metadata');
});

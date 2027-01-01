/**
 * TB-12 (#2086): a connection's limits hold on every route to the same effect.
 *
 * The owner's test books showed two effects an app could reach without the limit it was kept under: `journal.bulk`
 * imports bank statement lines inside a batch of entries — so a connection kept away from bank work could import a
 * whole statement — and it deletes one record of any allow-listed collection, while every `*.delete` command is
 * refused by name. A rule is the same story one step later: `autorule.create` records nothing itself, then deletes
 * every entry it matches.
 *
 * These are the gates themselves, so a failure names the limit that stopped holding. `partnerMayPrepare` is read by
 * discovery, by the prepare route, by the sandbox's own gate and by recording; the second half of this file (on
 * PostgreSQL) presses the real routes.
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { partnerMayPrepare, partnerStepRefusal, partnerFindAction, recordSaveDiscoveryAllowed } from '../server/services/agentPrepare';
import type { AgentGrantContext, AgentGrantRecord } from '../server/auth/agentGrant';
import { owner } from './helpers/commandTestUtils';

const statementLine = {
  id: 'line_1', date: '2026-03-11', description: 'Card settlement', amountCents: 125000, currency: 'USD',
};

describe('a connection’s limits hold on the step itself, not only on its name', () => {
  test('a batch that imports statement lines is bank work, so a connection kept away from bank work cannot send it', () => {
    const bulk = { transactions: [], bankLines: [statementLine] };
    assert.match(String(partnerStepRefusal('journal.bulk', bulk, ['entries'])), /bank statement lines/);
    assert.equal(partnerMayPrepare('journal.bulk', ['entries'], bulk), false, 'bank lines inside a batch of entries');
    assert.equal(partnerMayPrepare('journal.bulk', undefined, bulk), true, 'no choice of kinds: every kind is allowed');
    assert.equal(partnerMayPrepare('journal.bulk', ['entries', 'bank'], bulk), true, 'the owner kept it for bank work');
  });

  test('a batch of entries alone is still entries work, so the ordinary use is not narrowed', () => {
    const entry = {
      date: '2026-03-20', description: 'Paper and pens',
      lines: [{ accountId: 'acc_exp', amountCents: 4500 }, { accountId: 'acc_cash', amountCents: -4500 }],
    };
    assert.equal(partnerStepRefusal('journal.bulk', { transactions: [entry] }, ['entries']), null);
    assert.equal(partnerMayPrepare('journal.bulk', ['entries'], { transactions: [entry] }), true);
    assert.equal(partnerMayPrepare('journal.bulk', ['entries'], { bankLines: [] }), true, 'an empty list imports nothing');
  });

  test('a connection never deletes, so a batch that deletes a record is refused whatever kinds it was kept for', () => {
    for (const work of [undefined, ['entries'], ['entries', 'bank'], ['sales', 'purchases', 'bank', 'entries', 'details', 'projects', 'stock', 'payments']] as const) {
      const deleting = { entityMutation: { collection: 'invoices', docId: 'inv_1', action: 'delete' } };
      assert.match(String(partnerStepRefusal('journal.bulk', deleting, work)), /delete/);
      assert.equal(partnerMayPrepare('journal.bulk', work, deleting), false);
      const updating = { entityMutation: { collection: 'invoices', docId: 'inv_1', action: 'update', data: { notes: 'Paid by card' } } };
      assert.equal(partnerMayPrepare('journal.bulk', work, updating), true, 'a change of a record is not a delete');
    }
  });

  test('a rule that deletes entries is refused on create and on update, whatever kinds it was kept for', () => {
    const rule = { name: 'Bank fee', condition: { descriptionContains: 'FEE' }, action: { deleteTransaction: true } };
    for (const work of [undefined, ['bank'], ['bank', 'entries']] as const) {
      assert.match(String(partnerStepRefusal('autorule.create', { rule }, work)), /deletes entries/);
      assert.equal(partnerMayPrepare('autorule.create', work, { rule }), false);
      assert.equal(partnerMayPrepare('autorule.update', work, { id: 'rule_1', data: { action: { deleteTransaction: true } } }), false);
    }
    const tagging = { name: 'Bank fee', condition: { descriptionContains: 'FEE' }, action: { addTags: ['fees'] } };
    assert.equal(partnerMayPrepare('autorule.create', ['bank'], { rule: tagging }), true, 'a rule that only tags is ordinary bank work');
    assert.equal(partnerMayPrepare('autorule.update', ['bank'], { id: 'rule_1', data: { action: { deleteTransaction: false } } }), true);
  });

  test('the reason is a sentence about what the step would do, so a refusal can say which limit it hit', () => {
    const deleting = partnerStepRefusal('journal.bulk', { entityMutation: { collection: 'bills', docId: 'bill_1', action: 'delete' } });
    assert.equal(typeof deleting, 'string');
    assert.ok((deleting ?? '').length > 30);
    assert.doesNotMatch(String(deleting), /undefined|null|\[object/, 'no internal words reach the person');
  });

  test('a generic record save is authorized by the collection and template it writes', () => {
    const save = (collection: string, data: Record<string, unknown> = {}) => ({ collection, data });
    for (const [collection, work] of [
      ['purchaseOrders', 'purchases'], ['estimates', 'sales'], ['inventory', 'stock'],
      ['projects', 'projects'], ['loans', 'payments'], ['assets', 'entries'], ['taxRates', 'entries'],
    ] as const) {
      assert.equal(partnerMayPrepare('record.save', ['details'], save(collection)), false, collection);
      assert.equal(partnerMayPrepare('record.save', [work], save(collection)), true, collection);
      assert.match(String(partnerStepRefusal('record.save', save(collection), ['details'])), /outside.*permitted work/);
    }
    const invoiceRule = { type: 'invoice', invoiceTemplate: { items: [] } };
    assert.equal(partnerMayPrepare('record.save', ['sales'], save('recurring', invoiceRule)), true);
    assert.equal(partnerMayPrepare('record.save', ['details'], save('recurring', invoiceRule)), false);
    assert.equal(partnerMayPrepare('record.save', ['entries'], save('recurring', { type: 'bill', billTemplate: {} })), false);
    assert.equal(partnerMayPrepare('record.save', ['details'], save('recurring')), false, 'an unclear template fails closed');
    assert.equal(partnerMayPrepare('record.save', undefined, save('not-a-collection')), true, 'schema validation remains the final collection gate');
  });

  test('restricted discovery offers record.save only for words naming an allowed collection', () => {
    const context = (work: AgentGrantRecord['work']): AgentGrantContext => {
      const grant: AgentGrantRecord = {
        id: 'grant_discovery', workspaceId: 'ws_discovery', personId: owner.uid,
        clientId: 'client_discovery', clientName: 'Partner App', purpose: 'Bookkeeping',
        operations: ['books.read', 'drafts.prepare'], fields: [], sources: [],
        budget: { requestsPerDay: 1000, evidencePerDay: 100, proposalsPerDay: 100 },
        status: 'active', policyVersion: '2026-01', oauthFlow: 'authorization_code_pkce', tokenVersion: 1,
        createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z', expiresAt: '2027-12-01T00:00:00Z',
        revokedAt: null, codeHash: null, codeChallenge: null, codeChallengeMethod: null, codeExpiresAt: null,
        codeUsedAt: null, refreshHash: null, refreshExpiresAt: null,
        usage: { day: '2026-12-01', requests: 0, evidence: 0, proposals: 0 }, lastAccessAt: null, schedules: [], work,
      };
      return {
        grant,
        client: { id: grant.clientId, workspaceId: grant.workspaceId, clientId: grant.clientId, name: grant.clientName, status: 'active', createdBy: owner.uid, createdAt: grant.createdAt, updatedAt: grant.updatedAt },
        workspaceId: grant.workspaceId, workspace: { uid: owner.uid, members: [owner.uid], roles: { [owner.uid]: 'owner' }, currency: 'USD' }, personId: owner.uid, role: 'owner', plan: 'enterprise',
        operations: grant.operations, grantOperations: grant.operations, tokenScope: grant.operations, fields: [], sources: [], purpose: grant.purpose, budget: grant.budget,
        claims: { jti: 'jti_discovery', grantId: grant.id, clientId: grant.clientId, workspaceId: grant.workspaceId, personId: owner.uid, scope: grant.operations, tokenVersion: 1, aud: 'ledgerflow-agent', iss: 'ledgerflow', iat: 1_764_547_200, exp: 1_796_083_200 } as AgentGrantContext['claims'],
      };
    };
    const purchases = context(['purchases']);
    const purchaseOrder = partnerFindAction(purchases, { words: 'purchase order' });
    assert.ok(purchaseOrder.actions.some(action => action.action === 'record.save'), 'an unambiguous allowed collection is offered');
    const invoice = partnerFindAction(purchases, { words: 'invoice' });
    assert.equal(invoice.actions.some(action => action.action === 'record.save'), false, 'sales work does not expose record.save');
    assert.equal(recordSaveDiscoveryAllowed('nonsense', ['purchases']), false);
    assert.equal(recordSaveDiscoveryAllowed('estimate', ['sales']), true);
    assert.equal(recordSaveDiscoveryAllowed('recurring invoice', ['entries']), false);
    assert.equal(recordSaveDiscoveryAllowed('recurring invoice', ['sales']), true);
  });

  test('nothing else a connection may prepare is narrowed by this', () => {
    for (const command of ['journal.create', 'payment.receive', 'customer.create', 'autorule.create', 'reconciliations.bankline', 'record.save']) {
      assert.equal(partnerMayPrepare(command), true, command);
      assert.equal(partnerMayPrepare(command, undefined, {}), true, command);
    }
    assert.equal(partnerMayPrepare('record.delete'), false, 'deleting stays out of a connection’s hands');
    assert.equal(partnerMayPrepare('journal.delete'), false);
  });
});

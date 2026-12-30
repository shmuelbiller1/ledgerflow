/**
 * F-17: guards on risky account changes. Archiving an account that still holds money, has open
 * items or is used by a schedule/budget/asset is refused; a kind change with posted entries in an
 * unlocked period is refused when it regroups reports and warned (and recorded) otherwise. Delete
 * with entries stays refused and names the account and entry count. Every path goes through the
 * one shared guard: the command, the REST route and the connector ingestion path.
 */
process.env.ENCRYPTION_SECRET ||= 'test-ledgerflow-encr-secret-32ch';
process.env.SYSTEM_SALT ||= 'test-ledgerflow-salt-32b-deterministic';

import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import type { Request } from 'express';
import { executeCommand } from '../server/utils/commandExecutor';
import { chartAccountDeleteCommand, chartAccountUpdateCommand } from '../server/commands/chartAccounts';
import { ingestExternalRecordViaCommand } from '../server/integrations/commandIngestion';
import type { Firestore } from '../server/db/firestore';
import { captureResponse, commandHarness, fakeRequest, MemoryDb, owner, runnerDependencies, seedWorkspace, workspaceId } from './helpers/commandTestUtils';

type Outcome = { ok: boolean; status?: number; code?: string; message?: string; data?: { warning?: string; impact?: { entries: number; balanceCents: number; currency: string; earliestDate: string | null; latestDate: string | null; openItems: number } } };

const account = (id: string, fields: Record<string, unknown> = {}) => ({
  id, workspaceId, uid: owner.uid, name: 'Rent', code: '6100', type: 'expense', category: 'Operating', balanceCents: 0, ...fields,
});

const entry = (id: string, date: string, lines: Array<{ accountId: string; amountCents: number }>, extra: Record<string, unknown> = {}) => ({
  id, workspaceId, uid: owner.uid, date, description: id, status: 'completed', type: 'actual', currency: 'USD',
  lines: lines.map(line => ({ ...line, description: id })), ...extra,
});

const runUpdate = (db: MemoryDb, input: Record<string, unknown>): Promise<Outcome> => executeCommand(
  fakeRequest(owner, { workspaceId, input }) as unknown as Request,
  captureResponse().response,
  { definition: chartAccountUpdateCommand, workspaceId, input },
  runnerDependencies(db),
) as Promise<Outcome>;

const runDelete = (db: MemoryDb, input: Record<string, unknown>): Promise<Outcome> => executeCommand(
  fakeRequest(owner, { workspaceId, input }) as unknown as Request,
  captureResponse().response,
  { definition: chartAccountDeleteCommand, workspaceId, input },
  runnerDependencies(db),
) as Promise<Outcome>;

describe('F-17 archiving guard', () => {
  test('refuses an account with a non-zero balance, names it, the balance in its own currency, the open items and what to do first', async () => {
    const db = new MemoryDb();
    seedWorkspace(db, workspaceId, { currency: 'USD' });
    db.seed('chartAccounts/rent', account('rent', { currency: 'EUR' }));
    db.seed('transactions/t1', entry('t1', '2026-04-12', [{ accountId: 'rent', amountCents: 8540 }, { accountId: 'cash', amountCents: -8540 }], { currency: 'EUR' }));

    const outcome = await runUpdate(db, { id: 'rent', archived: true });

    assert.equal(outcome.ok, false);
    assert.equal(outcome.code, 'CONFLICT');
    assert.match(outcome.message || '', /"Rent" cannot be archived/);
    assert.match(outcome.message || '', /balance EUR 85\.40/);
    assert.match(outcome.message || '', /open items 1/);
    assert.match(outcome.message || '', /Reconcile or move the balance/);
    assert.equal(db.read('chartAccounts/rent')!.isArchived, undefined, 'the account stays active');
  });

  test('refuses an account with zero balance but open (unreconciled) items', async () => {
    const db = new MemoryDb();
    seedWorkspace(db);
    db.seed('chartAccounts/rent', account('rent'));
    db.seed('transactions/t1', entry('t1', '2026-04-01', [{ accountId: 'rent', amountCents: 5000 }, { accountId: 'cash', amountCents: -5000 }]));
    db.seed('transactions/t2', entry('t2', '2026-04-02', [{ accountId: 'rent', amountCents: -5000 }, { accountId: 'cash', amountCents: 5000 }]));
    db.seed('bankLines/b1', { id: 'b1', workspaceId, uid: owner.uid, accountId: 'rent', date: '2026-04-03', description: 'Pending', amountCents: -100, status: 'pending' });

    const outcome = await runUpdate(db, { id: 'rent', archived: true });

    assert.equal(outcome.ok, false);
    assert.match(outcome.message || '', /"Rent" cannot be archived/);
    assert.match(outcome.message || '', /balance USD 0\.00/);
    assert.match(outcome.message || '', /open items 3/);
    assert.equal(db.read('chartAccounts/rent')!.isArchived, undefined);
  });

  test('refuses when an open recurring item uses the account', async () => {
    const db = new MemoryDb();
    seedWorkspace(db);
    db.seed('chartAccounts/rent', account('rent'));
    db.seed('recurring/r1', { id: 'r1', workspaceId, uid: owner.uid, isActive: true, status: 'active', template: { lines: [{ accountId: 'rent', amountCents: 100 }] } });

    const outcome = await runUpdate(db, { id: 'rent', archived: true });

    assert.equal(outcome.ok, false);
    assert.match(outcome.message || '', /"Rent" cannot be archived/);
    assert.match(outcome.message || '', /active recurring items 1/);
    assert.equal(db.read('chartAccounts/rent')!.isArchived, undefined);
  });

  test('refuses when a budget line uses the account', async () => {
    const db = new MemoryDb();
    seedWorkspace(db);
    db.seed('chartAccounts/rent', account('rent'));
    db.seed('budgets/b1', { id: 'b1', workspaceId, uid: owner.uid, targetType: 'account', targetId: 'rent', amountCents: 50000, period: '2026' });

    const outcome = await runUpdate(db, { id: 'rent', archived: true });

    assert.equal(outcome.ok, false);
    assert.match(outcome.message || '', /"Rent" cannot be archived/);
    assert.match(outcome.message || '', /budget lines 1/);
    assert.equal(db.read('chartAccounts/rent')!.isArchived, undefined);
  });

  test('refuses when an asset/depreciation schedule uses the account', async () => {
    const db = new MemoryDb();
    seedWorkspace(db);
    db.seed('chartAccounts/rent', account('rent'));
    db.seed('assets/a1', { id: 'a1', workspaceId, uid: owner.uid, name: 'Van', status: 'active', assetAccountId: 'rent', expenseAccountId: 'rent' });

    const outcome = await runUpdate(db, { id: 'rent', archived: true });

    assert.equal(outcome.ok, false);
    assert.match(outcome.message || '', /"Rent" cannot be archived/);
    assert.match(outcome.message || '', /asset schedules 1/);
    assert.equal(db.read('chartAccounts/rent')!.isArchived, undefined);
  });
});

describe('F-17 kind change and impact guard', () => {
  test('refuses a kind change that regroups past entries in an unlocked period and names the affected reports', async () => {
    const db = new MemoryDb();
    seedWorkspace(db, workspaceId, { currency: 'USD', lockDate: '' });
    db.seed('chartAccounts/bank', account('bank', { name: 'Operating Bank', type: 'asset', subtype: 'bank', code: '1000' }));
    db.seed('transactions/t1', entry('t1', '2026-04-12', [{ accountId: 'bank', amountCents: 9000 }, { accountId: 'sales', amountCents: -9000 }]));

    const outcome = await runUpdate(db, { id: 'bank', subtype: 'receivable' });

    assert.equal(outcome.ok, false);
    assert.equal(outcome.code, 'CONFLICT');
    assert.match(outcome.message || '', /"Operating Bank" cannot change kind/);
    assert.match(outcome.message || '', /posted entries \(1\) in a period that is not locked/);
    assert.match(outcome.message || '', /Balance Sheet and Cash Flow/);
    assert.equal(db.read('chartAccounts/bank')!.subtype, 'bank');
  });

  test('allows a safe kind change with posted entries as a recorded warning naming the reports', async () => {
    const db = new MemoryDb();
    seedWorkspace(db);
    db.seed('chartAccounts/bank', account('bank', { name: 'Operating Bank', type: 'asset', subtype: 'bank', code: '1000' }));
    db.seed('transactions/t1', entry('t1', '2026-04-12', [{ accountId: 'bank', amountCents: 9000 }, { accountId: 'sales', amountCents: -9000 }]));

    const outcome = await runUpdate(db, { id: 'bank', subtype: 'savings' });

    assert.equal(outcome.ok, true, outcome.message);
    assert.match(outcome.data?.warning || '', /"Operating Bank" changed kind/);
    assert.match(outcome.data?.warning || '', /posted entries \(1\)/);
    assert.match(outcome.data?.warning || '', /Balance Sheet and Cash Flow/);
    assert.match(outcome.data?.warning || '', /recorded/);
    assert.equal(db.read('chartAccounts/bank')!.subtype, 'savings');
    const audit = chartAccountUpdateCommand.audit({ id: 'bank', subtype: 'savings' }, outcome.data as never);
    assert.ok(audit && !Array.isArray(audit) && String((audit.details as { warning?: string })?.warning || '').includes('changed kind'), 'the warning is kept in the audit details');
  });

  test('allows a regrouping kind change when every posted entry is only in a locked period, with a warning', async () => {
    const db = new MemoryDb();
    seedWorkspace(db, workspaceId, { currency: 'USD', lockDate: '2026-12-31' });
    db.seed('chartAccounts/bank', account('bank', { name: 'Operating Bank', type: 'asset', subtype: 'bank', code: '1000' }));
    db.seed('transactions/t1', entry('t1', '2026-04-12', [{ accountId: 'bank', amountCents: 9000 }, { accountId: 'sales', amountCents: -9000 }]));

    const outcome = await runUpdate(db, { id: 'bank', subtype: 'receivable' });

    assert.equal(outcome.ok, true, outcome.message);
    assert.match(outcome.data?.warning || '', /changed kind/);
    assert.match(outcome.data?.warning || '', /Balance Sheet and Cash Flow/);
    assert.equal(db.read('chartAccounts/bank')!.subtype, 'receivable');
  });

  test('reports what a change affects: entry count, balance, earliest and latest date', async () => {
    const db = new MemoryDb();
    seedWorkspace(db);
    db.seed('chartAccounts/rent', account('rent', { name: 'Rent' }));
    db.seed('transactions/t1', entry('t1', '2026-02-10', [{ accountId: 'rent', amountCents: 4000 }, { accountId: 'cash', amountCents: -4000 }]));
    db.seed('transactions/t2', entry('t2', '2026-05-20', [{ accountId: 'rent', amountCents: 4540 }, { accountId: 'cash', amountCents: -4540 }]));

    const previewOutcome = await chartAccountUpdateCommand.preview({ actor: owner.uid, workspaceId, db: db as unknown as Firestore, workspace: { currency: 'USD' }, role: 'owner' } as never, { id: 'rent', archived: true });
    assert.deepEqual((previewOutcome as { impact?: unknown }).impact && {
      entries: (previewOutcome as { impact: { entries: number } }).impact.entries,
      balanceCents: (previewOutcome as { impact: { balanceCents: number } }).impact.balanceCents,
      earliestDate: (previewOutcome as { impact: { earliestDate: string } }).impact.earliestDate,
      latestDate: (previewOutcome as { impact: { latestDate: string } }).impact.latestDate,
    }, { entries: 2, balanceCents: 8540, earliestDate: '2026-02-10', latestDate: '2026-05-20' });
  });
});

describe('F-17 delete stays refused and names account and entry count', () => {
  test('refuses deleting an account with entries', async () => {
    const db = new MemoryDb();
    seedWorkspace(db);
    db.seed('chartAccounts/rent', account('rent', { name: 'Rent' }));
    db.seed('transactions/t1', entry('t1', '2026-04-12', [{ accountId: 'rent', amountCents: 4000 }, { accountId: 'cash', amountCents: -4000 }]));
    db.seed('transactions/t2', entry('t2', '2026-04-13', [{ accountId: 'rent', amountCents: 2000 }, { accountId: 'cash', amountCents: -2000 }]));

    const outcome = await runDelete(db, { id: 'rent' });

    assert.equal(outcome.ok, false);
    assert.equal(outcome.code, 'CONFLICT');
    assert.match(outcome.message || '', /"Rent" cannot be deleted/);
    assert.match(outcome.message || '', /2 ledger entries/);
    assert.ok(db.read('chartAccounts/rent'));
  });
});

describe('F-17 no path bypasses the shared guard', () => {
  test('the REST command route refuses archiving a funded account', async () => {
    const harness = await commandHarness({
      commands: [chartAccountUpdateCommand],
      workspaceId,
      seed(db) {
        seedWorkspace(db);
        db.seed('chartAccounts/rent', account('rent', { name: 'Rent' }));
        db.seed('transactions/t1', entry('t1', '2026-04-12', [{ accountId: 'rent', amountCents: 8540 }, { accountId: 'cash', amountCents: -8540 }]));
      },
    });
    try {
      const res = await harness.run(owner.uid, 'chartaccount.update', { id: 'rent', archived: true });
      const body = await res.json() as Record<string, unknown>;
      assert.equal(res.status, 409, JSON.stringify(body));
      assert.match(String(body.message || ''), /"Rent" cannot be archived/);
      assert.match(String(body.message || ''), /balance USD 85\.40/);
      assert.equal(harness.db.read('chartAccounts/rent')!.isArchived, undefined);
    } finally {
      await harness.close();
    }
  });

  test('the connector ingestion path cannot archive a funded account through chartaccount.update', async () => {
    const db = new MemoryDb();
    seedWorkspace(db);
    const deps = runnerDependencies(db);
    const base = {
      db: db as unknown as Firestore, workspaceId, provider: 'xero' as const, connectionId: 'conn-f17',
      actorUser: owner, runnerDependencies: deps,
    };
    const imported = await ingestExternalRecordViaCommand({
      ...base, entityType: 'chartAccount', externalId: 'Account:rent', externalVersion: 'v1',
      commandName: 'chartaccount.create', input: { code: '6100', name: 'Rent', type: 'expense' },
    });
    assert.equal(imported.status, 'imported', JSON.stringify(imported));
    if (imported.status !== 'imported') return;
    db.seed('transactions/t1', { ...entry('t1', '2026-04-12', [{ accountId: imported.internalId, amountCents: 8540 }, { accountId: 'cash', amountCents: -8540 }]) });

    const updated = await ingestExternalRecordViaCommand({
      ...base, entityType: 'chartAccount', externalId: 'Account:rent', externalVersion: 'v2',
      commandName: 'chartaccount.create', input: { code: '6100', name: 'Rent Updated', type: 'expense' },
      onExistingLink: link => ({ commandName: 'chartaccount.update', input: { id: link.internalId, archived: true } }),
    });

    assert.equal(updated.status, 'quarantined', JSON.stringify(updated));
    if (updated.status === 'quarantined') {
      assert.equal(updated.refusal.status, 409);
      assert.match(updated.refusal.message, /"Rent" cannot be archived/);
    }
    assert.equal(db.read(`chartAccounts/${imported.internalId}`)!.isArchived, undefined);
  });
});

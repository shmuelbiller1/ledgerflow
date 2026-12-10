import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, test } from 'node:test';
import { z } from 'zod';
import {
  buildLeaseAmortizationSchedule,
  computeDeferredRevenueSlice,
  computeLeaseRightOfUsePresentValue,
  computeLoanInstallmentBreakdown,
} from '../domain/accounting';
import {
  defineExtension,
  readExtensionCustomFields,
  writeExtensionCustomFields,
} from '../extensions/contract';
import { createDefaultExtensionRegistry, ExtensionRegistry } from '../extensions/loader';
import { loansExtension, loansManifest } from '../extensions/loans';
import {
  activeExtensionRecordActions,
  activeExtensionRecordTabs,
  extensionDependenciesProblem,
} from '../extensions/manifestRegistry';
import {
  createExtensionContext,
  createExtensionScopedStore,
  extensionRecordDocId,
  safeExtensionKeySegment,
} from '../extensions/runtime';
import { verticalAccountingManifest } from '../extensions/verticalAccounting';
import { MODULES, modulesForBusiness, modulesProblem } from '../lib/modules';
import {
  GuestCommandTransport,
  resolveCommandTransport,
  ServerCommandTransport,
  StaleDocumentCommandContextError,
} from '../lib/commandTransport';
import { createDefaultCommandRegistry } from '../server/commands/defaultRegistry';
import type { CommandContext } from '../server/commands/types';
import { DomainEventBus } from '../server/events/outboxDispatcher';
import {
  RestoreError,
  verifyAndRebuildWorkspaceTransactionLines,
} from '../server/services/workspaceRestoreService';
import { assertWorkspaceActiveForCommand, CommandRefusal } from '../server/utils/commandExecutor';
import { MemoryDb } from './helpers/commandTestUtils';
import { layersViolationsForSource } from './layers-guard.test';

describe('EXT-1: Vertical Extensions & Domain Packs (#1073 §5)', () => {
  test('custom fields are validated and namespaced strictly under metadata.ext.<extensionId>', () => {
    const initialMeta = {
      source: 'manual',
      ext: {
        otherPack: { tag: 'keep-me' },
      },
    };
    const updated = writeExtensionCustomFields(initialMeta, loansManifest, 'loan', {
      lenderReference: '  LEND-99  ',
      collateralNote: 'Warehouse forklift',
    });

    assert.equal(updated.source, 'manual');
    assert.deepEqual(readExtensionCustomFields(updated, 'otherPack'), { tag: 'keep-me' });
    assert.deepEqual(readExtensionCustomFields(updated, 'loans'), {
      lenderReference: 'LEND-99',
      collateralNote: 'Warehouse forklift',
    });

    assert.throws(
      () => writeExtensionCustomFields(updated, loansManifest, 'loan', { unknownField: 'x' }),
      /Unknown custom field/,
    );
  });

  test('ExtensionRegistry enforces unique extension IDs, non-self dependencies, and unique command ownership', () => {
    const registry = new ExtensionRegistry();
    registry.register(loansExtension);

    assert.throws(() => registry.register(loansExtension), /Duplicate extension id: loans/);

    const conflicting = defineExtension({
      id: 'duplicate-cmd-pack',
      version: '1.0.0',
      meta: {
        label: { en: 'Conflict', he: 'התנגשות' },
        description: { en: 'Conflict', he: 'התנגשות' },
        category: 'lending',
      },
      settingsSchema: z.object({}),
      commands: loansExtension.commands,
    });
    assert.throws(() => registry.register(conflicting), /already owned by "loans"/);

    const depProblem = extensionDependenciesProblem(
      { 'retainage-pack': true, projects: false },
      [
        {
          id: 'retainage-pack',
          version: '1.0.0',
          meta: {
            label: { en: 'Retainage', he: 'עיכבון' },
            description: { en: 'Construction retainage', he: 'עיכבון קבלנים' },
            category: 'industry',
            dependsOn: ['projects'],
          },
          settingsSchema: z.object({}),
        },
      ],
    );
    assert.match(depProblem || '', /requires "projects" to remain enabled/);
  });

  test('central registries expose migrated vertical packs and respect workspace enablement without deleting data', async () => {
    const cmdRegistry = createDefaultCommandRegistry();
    assert.ok(cmdRegistry.get('loan.payment'));
    assert.ok(cmdRegistry.get('lease.capitalize'));
    assert.ok(cmdRegistry.get('revenue.recognize'));

    assert.ok(MODULES.some(m => m.id === 'loans'));
    assert.ok(MODULES.some(m => m.id === 'vertical-accounting'));
    assert.equal(modulesForBusiness('realestate')['vertical-accounting'], true);
    assert.equal(modulesProblem({ 'vertical-accounting': false }), null);

    // Record-page contributions hide cleanly when the extension is turned off:
    assert.equal(activeExtensionRecordTabs('invoice', { 'vertical-accounting': true }).length, 1);
    assert.equal(activeExtensionRecordTabs('invoice', { 'vertical-accounting': false }).length, 0);
    assert.equal(activeExtensionRecordActions('loan', { loans: true }).length, 1);
    assert.equal(activeExtensionRecordActions('loan', { loans: false }).length, 0);

    // Command execution gate refuses disabled extension commands with EXTENSION_DISABLED:
    assert.doesNotThrow(() => assertWorkspaceActiveForCommand({}, 'lease.capitalize'));
    assert.throws(
      () => assertWorkspaceActiveForCommand({ modules: { 'vertical-accounting': false } }, 'lease.capitalize'),
      (err: unknown) => err instanceof CommandRefusal && err.status === 409 && err.code === 'EXTENSION_DISABLED',
    );
    assert.throws(
      () => assertWorkspaceActiveForCommand({ modules: { loans: false } }, 'loan.payment'),
      (err: unknown) => err instanceof CommandRefusal && err.status === 409 && err.code === 'EXTENSION_DISABLED',
    );

    // Capability-scoped store isolates workspace + extension records and keeps data intact across disable/re-enable:
    const db = new MemoryDb() as unknown as CommandContext['db'];
    const storeWs1Loans = createExtensionScopedStore({ db, workspaceId: 'ws_1' }, null, 'loans');
    const storeWs1Compliance = createExtensionScopedStore({ db, workspaceId: 'ws_1' }, null, 'vertical-accounting');
    const storeWs2Loans = createExtensionScopedStore({ db, workspaceId: 'ws_2' }, null, 'loans');

    await storeWs1Loans.put('sched:1', { installment: 1, paid: true }, '2026-11-01T00:00:00.000Z');
    await storeWs1Compliance.put('sched:1', { contract: 'C-1' }, '2026-11-01T00:00:00.000Z');
    await storeWs2Loans.put('sched:1', { installment: 99, paid: false }, '2026-11-01T00:00:00.000Z');

    assert.deepEqual(await storeWs1Loans.get('sched:1'), { installment: 1, paid: true });
    assert.deepEqual(await storeWs1Compliance.get('sched:1'), { contract: 'C-1' });
    assert.deepEqual(await storeWs2Loans.get('sched:1'), { installment: 99, paid: false });
    assert.equal((await storeWs1Loans.list('sched:')).length, 1);

    // ExtensionContext blocks non-allowlisted collection reads and unowned collection writes:
    const fakeCtx = {
      actor: 'u1',
      workspaceId: 'ws_1',
      role: 'owner',
      user: { uid: 'u1' },
      db,
      workspace: {},
    } as unknown as CommandContext;
    const extCtx = createExtensionContext(fakeCtx, null, verticalAccountingManifest);
    await assert.rejects(() => extCtx.readWorkspaceRecord('apiKeys', 'secret_1'), /may not read collection/);
    await assert.rejects(() => extCtx.getOwnedRecord('loans', 'loan_1'), /does not own collection/);
  });

  test('EVT-1 eventHandlers run when extension is enabled and skip cleanly when disabled', async () => {
    const db = new MemoryDb();
    await db.collection('workspaces').doc('ws_enabled').set({ currency: 'USD', modules: { 'vertical-accounting': true } });
    await db.collection('workspaces').doc('ws_disabled').set({ currency: 'USD', modules: { 'vertical-accounting': false } });

    const bus = new DomainEventBus();
    const extReg = createDefaultExtensionRegistry();
    extReg.bindEventHandlers(bus);

    await bus.emit({
      id: 'evt_on_1',
      type: 'invoice.posted',
      version: 1,
      workspaceId: 'ws_enabled',
      actorUid: 'u1',
      commandName: 'invoice.post',
      entityType: 'invoices',
      entityId: 'inv_1',
      occurredAt: '2026-11-29T12:00:00.000Z',
      payload: {},
    }, { db: db as never });

    await bus.emit({
      id: 'evt_off_1',
      type: 'invoice.posted',
      version: 1,
      workspaceId: 'ws_disabled',
      actorUid: 'u1',
      commandName: 'invoice.post',
      entityType: 'invoices',
      entityId: 'inv_2',
      occurredAt: '2026-11-29T12:00:00.000Z',
      payload: {},
    }, { db: db as never });

    const onStore = createExtensionScopedStore({ db: db as never, workspaceId: 'ws_enabled' }, null, 'vertical-accounting');
    const offStore = createExtensionScopedStore({ db: db as never, workspaceId: 'ws_disabled' }, null, 'vertical-accounting');
    assert.ok(await onStore.get('invoicePosted:evt_on_1'));
    assert.equal(await offStore.get('invoicePosted:evt_off_1'), null);
  });

  test('scoped store preserves distinct non-ASCII / Hebrew keys without collision', async () => {
    const db = new MemoryDb();
    const store = createExtensionScopedStore({ db: db as never, workspaceId: 'ws_hebrew' }, null, 'loans');
    await store.put('payment:אב:1', { loanId: 'אב', amountCents: 1_000 });
    await store.put('payment:גד:1', { loanId: 'גד', amountCents: 2_000 });

    const first = await store.get('payment:אב:1');
    const second = await store.get('payment:גד:1');
    assert.deepEqual(first, { loanId: 'אב', amountCents: 1_000 });
    assert.deepEqual(second, { loanId: 'גד', amountCents: 2_000 });

    const listed = await store.list('payment:');
    assert.equal(listed.length, 2);
  });

  test('scaffold:extension generates a compliant defineExtension pack that passes layers-guard', () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'lf-ext-scaffold-'));
    try {
      execFileSync(process.execPath, [path.join(process.cwd(), 'scripts/scaffold.js'), 'extension', 'retainage-pack'], {
        env: { ...process.env, LF_SCAFFOLD_ROOT: tmpRoot },
      });
      const indexFile = path.join(tmpRoot, 'src/extensions/retainage-pack/index.ts');
      const cmdFile = path.join(tmpRoot, 'src/extensions/retainage-pack/retainagePackCommands.ts');
      assert.ok(fs.existsSync(indexFile));
      assert.ok(fs.existsSync(cmdFile));

      const indexSrc = fs.readFileSync(indexFile, 'utf8');
      assert.match(indexSrc, /defineExtension\(/);
      assert.deepEqual(layersViolationsForSource('src/extensions/retainage-pack/index.ts', indexSrc), []);
      assert.deepEqual(
        layersViolationsForSource('src/extensions/retainage-pack/retainagePackCommands.ts', fs.readFileSync(cmdFile, 'utf8')),
        [],
      );
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});

describe('ENG-1b: Pure Zero-I/O Accounting Kernel Schedules (#1073 §7)', () => {
  test('ASC 842 lease ROU present value and amortization schedule settle to exact zero closing liability', () => {
    const payments = Array.from({ length: 12 }, () => 100_000); // $1,000.00/mo for 12 months
    const pv = computeLeaseRightOfUsePresentValue(payments, 0.06, 12);
    assert.equal(pv, 1_161_893);

    const schedule = buildLeaseAmortizationSchedule(payments, 0.06, 12);
    assert.equal(schedule.length, 12);
    assert.equal(schedule[0].openingLiabilityCents, pv);
    assert.equal(schedule[11].closingLiabilityCents, 0);
    const totalPrincipal = schedule.reduce((sum, line) => sum + line.principalReductionCents, 0);
    assert.equal(totalPrincipal, pv);
  });

  test('ASC 842 lease amortization accrues unpaid interest onto liability during payment holidays', () => {
    const holidaySchedule = buildLeaseAmortizationSchedule([0, 120_000], 0.12, 12);
    assert.equal(holidaySchedule[0].openingLiabilityCents, 117_636);
    assert.equal(holidaySchedule[0].interestCents, 1_176);
    assert.equal(holidaySchedule[0].principalReductionCents, -1_176);
    assert.equal(holidaySchedule[0].closingLiabilityCents, 118_812);
    assert.equal(holidaySchedule[1].closingLiabilityCents, 0);
  });

  test('ASC 606 deferred-revenue recognition settles final-period remainder to exact contract cents', () => {
    const slices = [1, 2, 3].map(period => computeDeferredRevenueSlice(100_000, 3, period));
    assert.deepEqual(slices, [33_333, 33_333, 33_334]);
    assert.equal(slices.reduce((a, b) => a + b, 0), 100_000);
  });

  test('loan installment split separates interest and principal cleanly in integer minor units', () => {
    const split = computeLoanInstallmentBreakdown(120_000, 6, 12, 12);
    assert.equal(split.interestCents, 600);
    assert.equal(split.installmentCents, split.interestCents + split.principalCents);
    assert.equal(split.closingPrincipalCents, 120_000 - split.principalCents);
  });
});

describe('DB-1: Scalar Columns, transaction_lines Projection & Restore Verification (#1073 §4)', () => {
  test('migration defines generated scalar columns, transaction_lines projection, trigger parity, and backfill', () => {
    const sql = fs.readFileSync(
      path.join(process.cwd(), 'supabase/migrations/20261130020000_db1_projections_and_extension_records.sql'),
      'utf8',
    );
    for (const table of ['transactions', 'invoices', 'bills', 'payments', 'bankLines']) {
      assert.match(sql, new RegExp(`alter table public\\."${table}"[\\s\\S]*?add column if not exists book_date`));
      assert.match(sql, new RegExp(`alter table sandbox\\."${table}"[\\s\\S]*?add column if not exists book_date`));
    }
    assert.match(sql, /create table if not exists public\.transaction_lines/);
    assert.match(sql, /create index if not exists transaction_lines_ws_postable_acct_date_idx/);
    assert.match(sql, /create index if not exists transaction_lines_dimensions_gin_idx[\s\S]*?using gin \(dimensions jsonb_path_ops\)/);
    assert.match(sql, /create trigger lf_sync_transaction_lines[\s\S]*?on public\."transactions"/);
    assert.match(sql, /create trigger lf_sync_transaction_lines[\s\S]*?on sandbox\."transactions"/);
    assert.match(sql, /select public\.lf_rebuild_workspace_transaction_lines\(null\);/);
  });

  test('verifyAndRebuildWorkspaceTransactionLines checks postable net base-currency balance on restore', async () => {
    const db = new MemoryDb();
    await db.collection('transactions').doc('tx_ok').set({
      workspaceId: 'ws_restore_check',
      date: '2026-11-15',
      status: 'completed',
      lines: [
        { accountId: 'a_cash', amountCents: 25_000, baseAmountCents: 25_000 },
        { accountId: 'a_rev', amountCents: -25_000, baseAmountCents: -25_000 },
      ],
    });
    await db.collection('transactions').doc('tx_void_ignored').set({
      workspaceId: 'ws_restore_check',
      date: '2026-11-16',
      status: 'void',
      lines: [{ accountId: 'a_cash', amountCents: 999 }],
    });

    const okCheck = await verifyAndRebuildWorkspaceTransactionLines(db as never, 'ws_restore_check');
    assert.equal(okCheck.projectedLines, 3);
    assert.equal(okCheck.postableNetBaseCents, 0);

    await db.collection('transactions').doc('tx_corrupt').set({
      workspaceId: 'ws_restore_check',
      date: '2026-11-17',
      status: 'completed',
      lines: [
        { accountId: 'a_cash', amountCents: 500, baseAmountCents: 500 },
        { accountId: 'a_rev', amountCents: -500, baseAmountCents: -490 },
      ],
    });
    await assert.rejects(
      () => verifyAndRebuildWorkspaceTransactionLines(db as never, 'ws_restore_check'),
      (err: unknown) => err instanceof RestoreError && err.status === 400 && /out of balance/.test(err.message),
    );
  });
});

describe('UI-3: Unified CommandTransport Seam (#1073 §6)', () => {
  test('resolveCommandTransport routes guest/sample workspaces to GuestCommandTransport and live workspaces to ServerCommandTransport', async () => {
    const guest = new GuestCommandTransport({
      async 'customer.create'(input, ctx) {
        return { mode: 'guest', workspaceId: ctx.workspaceId, id: (input.customer as { id: string }).id };
      },
    });
    let active = true;
    const seenHeaders: Array<Record<string, string>> = [];
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      seenHeaders.push((init?.headers || {}) as Record<string, string>);
      return new Response(JSON.stringify({ status: 'success', data: { mode: 'server', id: 'cust_live' } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;

    try {
      const server = new ServerCommandTransport({
        isActiveContext: () => active,
      });
      const sampleRes = await resolveCommandTransport(true, server, guest).execute(
        'customer.create',
        { customer: { id: 'cust_guest' } },
        { workspaceId: 'sample', actorUid: 'guest' },
      );
      assert.deepEqual(sampleRes, { mode: 'guest', workspaceId: 'sample', id: 'cust_guest' });

      await assert.rejects(
        () => guest.execute('period.close', {}, { workspaceId: 'sample', actorUid: 'guest' }),
        /available only in a live workspace/,
      );

      const liveRes = await resolveCommandTransport(false, server, guest).execute(
        'customer.create',
        { customer: { id: 'cust_live' } },
        { workspaceId: 'ws_live', actorUid: 'u1' },
      );
      assert.deepEqual(liveRes, { mode: 'server', id: 'cust_live' });
      assert.match(seenHeaders[0]['Idempotency-Key'] || '', /^[A-Za-z0-9]{32}$/);

      active = false;
      await assert.rejects(
        () => server.execute('customer.create', {}, { workspaceId: 'ws_live', actorUid: 'u1' }),
        (err: unknown) => err instanceof StaleDocumentCommandContextError,
      );
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test('useEntityOperations delegates writes through CommandTransport without duplicated sample-posting branches', async () => {
    const hookSrc = fs.readFileSync(path.join(process.cwd(), 'src/hooks/useEntityOperations.ts'), 'utf8');
    assert.doesNotMatch(hookSrc, /withSamplePosting/);
    assert.doesNotMatch(hookSrc, /LedgerPostService/);
    assert.match(hookSrc, /getWorkspaceCommandTransport\(/);
    assert.doesNotMatch(hookSrc, /\{\s*description:\s*cleanDesc,\s*accountId,\s*accountName,\s*patternId\s*\}/);
    assert.match(hookSrc, /\[finalData\.customerId,\s*\(existingInvoice as Partial<Invoice>\)\.customerId\]/);
    assert.match(hookSrc, /\[finalData\.vendorId,\s*existingBill\.vendorId\]/);

    const { autoRuleLearnInput } = await import('../server/commands/rulePatterns');
    assert.equal(
      autoRuleLearnInput.safeParse({
        description: 'office supplies',
        accountId: 'acc_1',
        accountName: 'Office Expense',
      }).success,
      true,
    );
  });

  test('ServerCommandTransport retries a truncated 200 response with the same Idempotency-Key and treats accepted writes as saved', async () => {
    const seenIdempotencyKeys: string[] = [];
    let callCount = 0;
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      callCount++;
      const headers = (init?.headers || {}) as Record<string, string>;
      seenIdempotencyKeys.push(headers['Idempotency-Key'] || '');
      // HTTP 200 with truncated JSON body triggers ServerCommandError(..., accepted = true)
      return new Response('{"status":"success","data":{"id":"inv_', {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;

    try {
      let acceptedCallbacks = 0;
      const transport = new ServerCommandTransport({
        onAcceptedResult: () => {
          acceptedCallbacks++;
        },
      });
      const result = await transport.execute(
        'invoice.create',
        { id: 'inv_cut' },
        { workspaceId: 'ws_live', actorUid: 'u1' },
      );
      assert.deepEqual(result, {});
      assert.equal(callCount, 2, 'retries once with same idempotency key before accepting empty result');
      assert.equal(seenIdempotencyKeys[0], seenIdempotencyKeys[1]);
      assert.equal(acceptedCallbacks, 1);

      let contextCurrent = true;
      let fetchSentAfterSwitch = 0;
      globalThis.fetch = (async () => {
        fetchSentAfterSwitch++;
        return new Response('{}', { status: 200 });
      }) as typeof fetch;
      const guarded = new ServerCommandTransport({
        isActiveContext: () => contextCurrent,
        async getToken() {
          contextCurrent = false;
          return 'tok_after_switch';
        },
      });
      await assert.rejects(
        () => guarded.execute('invoice.create', { id: 'inv_stale' }, { workspaceId: 'ws_live', actorUid: 'u1' }),
        (err: unknown) => err instanceof StaleDocumentCommandContextError,
      );
      assert.equal(fetchSentAfterSwitch, 0, 'workspace switch during token acquisition aborts before fetch');

      const seenSleeps: number[] = [];
      let rateLimitAttempts = 0;
      globalThis.fetch = (async () => {
        rateLimitAttempts++;
        if (rateLimitAttempts === 1) {
          return new Response(JSON.stringify({ message: 'Slow down' }), {
            status: 429,
            headers: { 'Content-Type': 'application/json', 'Retry-After': '3' },
          });
        }
        return new Response(JSON.stringify({ data: { id: 'inv_429_ok' } }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }) as typeof fetch;
      const rateLimited = new ServerCommandTransport({
        isActiveContext: () => true,
        async getToken() { return null; },
        async sleep(ms) { seenSleeps.push(ms); },
      });
      const recovered = await rateLimited.execute('invoice.create', { id: 'inv_429_ok' }, { workspaceId: 'ws_live', actorUid: 'u1' });
      assert.equal(recovered.id, 'inv_429_ok');
      assert.deepEqual(seenSleeps, [3000], 'honors bounded Retry-After header on 429');
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test('long Hebrew identifiers and archive remapBackupIds preserve deterministic extensionRecordDocIds', async () => {
    const { MemoryDb } = await import('./helpers/commandTestUtils');
    const { remapBackupIds } = await import('../server/services/accountArchiveService');
    const db = new MemoryDb();
    const asFs = db as unknown as import('../server/db/firestore').Firestore;
    const store = createExtensionScopedStore({ db: asFs, workspaceId: 'ws_src' }, null, 'loans');

    const longHebrewLoanId = 'ה'.repeat(40);
    const paymentKey = `payment:${safeExtensionKeySegment(longHebrewLoanId)}:1`;
    await store.put(paymentKey, { loanId: longHebrewLoanId, installment: 1, date: '2026-03-01' });
    assert.equal((await store.get(paymentKey))?.loanId, longHebrewLoanId);

    const oldDocId = extensionRecordDocId('ws_src', 'loans', paymentKey);
    const leaseDocId = extensionRecordDocId('ws_src', 'vertical-accounting', 'lease:Office');
    const { backup, ids } = remapBackupIds(
      {
        workspace: { id: 'ws_src' },
        loans: [
          { id: longHebrewLoanId, workspaceId: 'ws_src', name: 'Hebrew Loan' },
          { id: '1', workspaceId: 'ws_src', name: 'Numeric Loan One' },
          { id: ':'.repeat(120), workspaceId: 'ws_src', name: 'Hashed Segment Loan' },
          { id: 'vertical-accounting', workspaceId: 'ws_src', name: 'Extension Namespace Collision Loan' },
        ],
        transactions: [
          { id: 'tx_src_1', workspaceId: 'ws_src', description: 'Posting' },
        ],
        extensionRecords: [
          {
            id: oldDocId,
            workspaceId: 'ws_src',
            extensionId: 'loans',
            key: paymentKey,
            value: { loanId: longHebrewLoanId, installment: 1 },
          },
          {
            id: leaseDocId,
            workspaceId: 'ws_src',
            extensionId: 'vertical-accounting',
            key: 'lease:1',
            value: { leaseName: '1', pvAmountCents: 120000 },
          },
          {
            id: extensionRecordDocId('ws_src', 'loans', 'payment:1:1'),
            workspaceId: 'ws_src',
            extensionId: 'loans',
            key: 'payment:1:1',
            value: { loanId: '1', installment: 1 },
          },
          {
            id: extensionRecordDocId('ws_src', 'vertical-accounting', 'revenue:1:1'),
            workspaceId: 'ws_src',
            extensionId: 'vertical-accounting',
            key: 'revenue:1:1',
            value: { contractId: '1', periodId: '1', transactionId: 'tx_src_1' },
          },
          {
            id: extensionRecordDocId('ws_src', 'vertical-accounting', 'revenue:1:tx_src_1'),
            workspaceId: 'ws_src',
            extensionId: 'vertical-accounting',
            key: 'revenue:1:tx_src_1',
            value: { contractId: '1', periodId: null, transactionId: 'tx_src_1' },
          },
          {
            id: extensionRecordDocId('ws_src', 'loans', `payment:${safeExtensionKeySegment(':'.repeat(120))}:1`),
            workspaceId: 'ws_src',
            extensionId: 'loans',
            key: `payment:${safeExtensionKeySegment(':'.repeat(120))}:1`,
            value: { loanId: ':'.repeat(120), installment: 1 },
          },
        ],
      },
      'ws_dst',
    );
    const newLoanId = ids.get(longHebrewLoanId)!;
    const newNumericLoanId = ids.get('1')!;
    const newHashedLoanId = ids.get(':'.repeat(120))!;
    const newTxId = ids.get('tx_src_1')!;
    assert.ok(newLoanId && newLoanId !== longHebrewLoanId);
    assert.ok(newNumericLoanId && newNumericLoanId !== '1');
    assert.ok(newHashedLoanId);
    const rows = backup.extensionRecords as Array<Record<string, unknown>>;
    const expectedLoanKey = `payment:${safeExtensionKeySegment(newLoanId)}:1`;
    assert.equal(rows[0].key, expectedLoanKey);
    assert.equal(rows[0].id, extensionRecordDocId('ws_dst', 'loans', expectedLoanKey));
    assert.equal((rows[0].value as Record<string, unknown>).loanId, newLoanId);
    assert.equal(rows[1].extensionId, 'vertical-accounting', 'extensionId namespace stays literal even when an entity id matches');
    assert.equal(rows[1].key, 'lease:1', 'plain lease name colliding with loan ID 1 is never remapped');
    assert.equal(rows[1].id, extensionRecordDocId('ws_dst', 'vertical-accounting', 'lease:1'));

    const expectedNumericLoanKey = `payment:${safeExtensionKeySegment(newNumericLoanId)}:1`;
    assert.equal(rows[2].key, expectedNumericLoanKey, 'installment segment 1 stays literal 1 when loanId is 1');
    assert.equal(rows[2].id, extensionRecordDocId('ws_dst', 'loans', expectedNumericLoanKey));

    assert.equal(rows[3].key, 'revenue:1:1', 'explicit contractId/periodId labels colliding with loan ID 1 stay literal');
    assert.equal((rows[3].value as Record<string, unknown>).contractId, '1');
    assert.equal((rows[3].value as Record<string, unknown>).periodId, '1');
    assert.equal((rows[3].value as Record<string, unknown>).transactionId, newTxId);

    const expectedRevenueTxKey = `revenue:1:${safeExtensionKeySegment(newTxId)}`;
    assert.equal(rows[4].key, expectedRevenueTxKey, 'fallback transactionId segment in revenue key remaps while contractId label stays literal');
    assert.equal(rows[4].id, extensionRecordDocId('ws_dst', 'vertical-accounting', expectedRevenueTxKey));

    const expectedHashedLoanKey = `payment:${safeExtensionKeySegment(newHashedLoanId)}:1`;
    assert.equal(rows[5].key, expectedHashedLoanKey, 'sha256-hashed key segment resolves original loanId via rawValue.loanId');
    assert.equal(rows[5].id, extensionRecordDocId('ws_dst', 'loans', expectedHashedLoanKey));
  });
});

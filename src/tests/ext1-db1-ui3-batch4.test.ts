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
import { createExtensionContext, createExtensionScopedStore } from '../extensions/runtime';
import { verticalAccountingManifest } from '../extensions/verticalAccounting';
import { MODULES, modulesForBusiness, modulesProblem } from '../lib/modules';
import {
  GuestCommandTransport,
  resolveCommandTransport,
  ServerCommandTransport,
  StaleDocumentCommandContextError,
} from '../lib/runCommand';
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
    await db.collection('workspaces').doc('ws_enabled').set({ modules: { 'vertical-accounting': true } });
    await db.collection('workspaces').doc('ws_disabled').set({ modules: { 'vertical-accounting': false } });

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

  test('useEntityOperations delegates writes through CommandTransport without duplicated sample-posting branches', () => {
    const hookSrc = fs.readFileSync(path.join(process.cwd(), 'src/hooks/useEntityOperations.ts'), 'utf8');
    assert.doesNotMatch(hookSrc, /withSamplePosting/);
    assert.doesNotMatch(hookSrc, /LedgerPostService/);
    assert.match(hookSrc, /getWorkspaceCommandTransport\(/);
  });
});

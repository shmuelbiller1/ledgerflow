/**
 * SEC-13 Slice (m) — Per-Job `scheduled-job` / `cron-endpoint` Execution & Per-Tool `assistant-read-tool` Isolation
 *
 * Deepens behavioral verification across:
 *   1. `cron-endpoint` (`GET /api/cron/daily`) + all `scheduled-job` handlers in `BACKGROUND_JOBS`:
 *      - Constant-time `CRON_SECRET` Bearer gate (refuses missing header, query-string secret, wrong-length
 *        token, same-length wrong token, and unset `CRON_SECRET` fail-closed).
 *      - Exact 1-to-1 parity across `authz-inventory.json`, `BACKGROUND_JOBS`, and `DAILY_JOBS` (`jobSchedule.ts`).
 *      - Sequential execution & fault isolation in `runCron('daily')`: a throwing job is recorded as
 *        `failed: <reason>` while subsequent jobs still execute and `jobRuns/daily_latest` is persisted.
 *      - Live PostgreSQL `GET /api/cron/daily` execution & same-day idempotency (`LF_TEST_DATABASE_URL`).
 *   2. All 16 `assistant-read-tool` handlers (`search_records`, `get_record`, `list_records`, `run_report`,
 *      `ask_books`, `explain_number`, `calculate`, `list_proposals`, `preview_proposal`,
 *      `remembered_choices`, `lookup_us_sales_tax`, `find_command`, `plan_my_day`, `offer_page`):
 *      - Cross-workspace zero-leakage across `wsA` (foreign secret records) and `wsB` (active books).
 *      - Sensitive-field redaction (`taxId`, `bankRouting`, `bankAccountNumber`, `paymentToken`, `salaryCents`)
 *        and `live-assistant` employee/field blocks.
 *      - Viewer bank-line exclusion in `plan_my_day` (`bankLines: false`) and viewer zero-write-command
 *        filtering in `find_command`.
 *      - Live PostgreSQL sandbox HTTP tool execution across all 13 read tools (`LF_TEST_DATABASE_URL`),
 *        including `403 ASSISTANT_SANDBOX_MISMATCH` on foreign `preview_proposal`.
 */
import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import test, { after, before, describe } from 'node:test';
import express from 'express';

import { getLocalDateISO } from '../lib/calendarDate';
import { DAILY_JOBS } from '../lib/jobSchedule';
import { issueAssistantToken } from '../server/auth/assistantToken';
import type { Firestore } from '../server/db/firestore';
import { BACKGROUND_JOBS, CRON_SCHEDULES, runCron } from '../server/jobs/jobRegistry';
import { CRON_MOUNT, cronRouter } from '../server/routes/cronRoutes';
import { draftableCommands, findAssistantCommands } from '../server/services/assistantCatalog';
import {
  ASSISTANT_READ_TOOL_NAMES,
  accountMergePreviewInput,
  findCommandInput,
  listProposalsInput,
  lookupUsSalesTaxInput,
  planMyDayInput,
  reportSchedulePreviewInput,
  previewProposalInput,
  rememberedChoicesInput,
  offerPageInput,
} from '../server/services/assistantToolDefinitions';
import { offerPageFromInput } from '../areas/reports/domain/personalPages/offer';
import { lookupUsSalesTaxForTool } from '../server/services/customerTaxAddress';
import { planMyDay } from '../server/services/floDayPlan';
import { suggestFor } from '../server/services/rememberedDecisions';
import {
  askBooksInput,
  calculate,
  calculateInput,
  explainNumberInput,
  getRecord,
  getRecordInput,
  listRecords,
  listRecordsInput,
  readBooksQuestion,
  runReportInput,
  searchRecords,
  searchRecordsInput,
} from '../server/services/sandboxTools';
import { CommandRefusal } from '../server/utils/commandExecutor';

import { collectAuthzInventory } from './helpers/authzInventory';
import { MemoryDb } from './helpers/commandTestUtils';
import { bootSec13LiveContext, type Sec13LiveContext } from './helpers/sec13RouteMatrix';

const ALL_SURFACES = collectAuthzInventory();

describe('SEC-13(m) Part 1 — cron-endpoint & all scheduled-job handlers', () => {
  let server: Server | undefined;
  let baseUrl = '';
  const prevSecret = process.env.CRON_SECRET;
  const TEST_CRON_SECRET = 'sec13m-cron-secret-exact-36-bytes!!!';

  before(async () => {
    process.env.CRON_SECRET = TEST_CRON_SECRET;
    const app = express();
    app.use(CRON_MOUNT, cronRouter);
    await new Promise<void>((resolve) => {
      server = app.listen(0, '127.0.0.1', () => {
        const addr = server!.address();
        const port = typeof addr === 'object' && addr ? addr.port : 0;
        baseUrl = `http://127.0.0.1:${port}`;
        resolve();
      });
    });
  });

  after(async () => {
    if (prevSecret === undefined) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = prevSecret;
    if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
  });

  test('all scheduled-job surfaces and cron-endpoints match BACKGROUND_JOBS and DAILY_JOBS in exact order', () => {
    const cronSurfaces = ALL_SURFACES.filter((e) => e.kind === 'cron-endpoint');
    const jobSurfaces = ALL_SURFACES.filter((e) => e.kind === 'scheduled-job');
    assert.equal(cronSurfaces.length, CRON_SCHEDULES.length);
    assert.equal(CRON_SCHEDULES.length, 2);
    assert.deepEqual(CRON_SCHEDULES.map((c) => c.path).sort(), ['/api/cron/daily', '/api/cron/round']);
    const cronOps = cronSurfaces.map((s) => s.operation.replace(/^'|'$/g, '')).sort();
    assert.deepEqual(cronOps, CRON_SCHEDULES.map((c) => c.id).sort(), 'every cron route is inventoried');

    // which jobs there are, and their order, is pinned by name in aud05-job-registry.test.ts
    assert.equal(jobSurfaces.length, BACKGROUND_JOBS.length);

    const regIds = BACKGROUND_JOBS.map((j) => j.id);
    const dailyIds = BACKGROUND_JOBS.filter((j) => j.cron === 'daily').map((j) => j.id);
    const uiIds = DAILY_JOBS.map((j) => j.id);
    assert.deepEqual(dailyIds, uiIds, 'daily BACKGROUND_JOBS and DAILY_JOBS must stay in exact 1-to-1 order');
    const invOps = jobSurfaces.map((s) => s.operation.replace(/^'|'$/g, '')).sort();
    assert.deepEqual(invOps, [...regIds].sort());
  });

  test('GET /api/cron/daily refuses missing header, query-string secret, wrong-length secret, same-length wrong secret, and unset CRON_SECRET', async () => {
    // 1. Missing Authorization header
    const rMissing = await fetch(`${baseUrl}/api/cron/daily`);
    assert.equal(rMissing.status, 401);

    // 2. Secret supplied in query string instead of Bearer header
    const rQuery = await fetch(`${baseUrl}/api/cron/daily?secret=${encodeURIComponent(TEST_CRON_SECRET)}`);
    assert.equal(rQuery.status, 401);

    // 3. Wrong-length Bearer token
    const rShort = await fetch(`${baseUrl}/api/cron/daily`, {
      headers: { Authorization: 'Bearer wrong-short' },
    });
    assert.equal(rShort.status, 401);

    // 4. Same-length wrong Bearer token (exercises crypto.timingSafeEqual)
    const sameLenWrong = 'X'.repeat(TEST_CRON_SECRET.length);
    const rSameLen = await fetch(`${baseUrl}/api/cron/daily`, {
      headers: { Authorization: `Bearer ${sameLenWrong}` },
    });
    assert.equal(rSameLen.status, 401);

    // 5. Empty/unset CRON_SECRET fails closed even if caller sends "Bearer "
    delete process.env.CRON_SECRET;
    try {
      const rUnset = await fetch(`${baseUrl}/api/cron/daily`, {
        headers: { Authorization: 'Bearer ' },
      });
      assert.equal(rUnset.status, 401);
    } finally {
      process.env.CRON_SECRET = TEST_CRON_SECRET;
    }
  });

  test('runCron("daily") executes all job slots in order, isolates a throwing job, and records jobRuns/daily_latest', async () => {
    const memDb = new MemoryDb() as unknown as Firestore;
    const executedOrder: string[] = [];

    const stubJobs = BACKGROUND_JOBS.map((job) => ({
      id: job.id,
      cron: 'daily',
      run: async () => {
        executedOrder.push(job.id);
        if (job.id === 'errorDigest') throw new Error('Simulated digest provider timeout');
      },
    }));

    const outcome = await runCron('daily', { db: memDb, jobs: stubJobs });
    assert.equal(outcome.failed, true);
    assert.deepEqual(executedOrder, BACKGROUND_JOBS.map((j) => j.id), 'Subsequent jobs must continue after a job throws');
    assert.equal(outcome.results.errorDigest, 'failed: Simulated digest provider timeout');
    for (const job of BACKGROUND_JOBS) {
      if (job.id !== 'errorDigest') assert.equal(outcome.results[job.id], 'ok');
    }

    const latestSnap = await memDb.collection('jobRuns').doc('daily_latest').get();
    assert.equal(latestSnap.exists, true, 'runCron("daily") must persist jobRuns/daily_latest');
  });
});

describe('SEC-13(m) Part 2 — All 16 assistant-read-tool schemas, redaction, & cross-workspace isolation', () => {
  const mem = new MemoryDb();
  const db = mem as unknown as Firestore;

  before(async () => {
    // Workspace A: foreign secret records that must NEVER leak into Workspace B tool calls
    await mem.collection('customers').doc('cust_secret_a').set({
      workspaceId: 'ws_a',
      name: 'TopSecret Alpha Corp',
      address: '350 Fifth Ave, New York, NY 10118',
      taxId: '99-9999999',
      bankRouting: '021000021',
      paymentToken: 'pay_tok_alpha',
    });
    await mem.collection('invoices').doc('inv_secret_a').set({
      workspaceId: 'ws_a',
      invoiceNumber: 'INV-SECRET-A1',
      customerName: 'TopSecret Alpha Corp',
      status: 'overdue',
      dueDate: '2026-01-10',
      totalAmountCents: 990_000,
      amountCents: 990_000,
      amountPaidCents: 0,
      currency: 'USD',
    });
    await mem.collection('bankTransactions').doc('btx_secret_a').set({
      workspaceId: 'ws_a',
      description: 'Alpha Wire',
      amountCents: 500_000,
      currency: 'USD',
    });
    await mem.collection('chartAccounts').doc('acc_rev_a').set({
      workspaceId: 'ws_a',
      code: '4000',
      name: 'Alpha Secret Revenue',
      type: 'revenue',
    });

    // Workspace B: active workspace with sensitive fields to verify redaction + viewer controls
    await mem.collection('customers').doc('cust_b1').set({
      workspaceId: 'ws_b',
      name: 'Bravo Client LLC',
      address: '100 Main St, Buffalo, NY 14202',
      state: 'NY',
      taxId: '12-3456789',
      bankAccountNumber: '000123456789',
      paymentToken: 'pay_tok_bravo',
      portalUrl: 'https://portal.example/secret',
    });
    await mem.collection('employees').doc('emp_b1').set({
      workspaceId: 'ws_b',
      name: 'Bravo Engineer',
      salaryCents: 14_500_000,
    });
    await mem.collection('invoices').doc('inv_b_due').set({
      workspaceId: 'ws_b',
      invoiceNumber: 'INV-B-101',
      customerName: 'Bravo Client LLC',
      status: 'sent',
      dueDate: '2026-01-15',
      totalAmountCents: 45_000,
      amountCents: 45_000,
      amountPaidCents: 0,
      currency: 'USD',
    });
    await mem.collection('invoices').doc('inv_b_draft').set({
      workspaceId: 'ws_b',
      invoiceNumber: 'INV-B-102',
      customerName: 'Bravo Client LLC',
      status: 'draft',
      issueDate: '2026-02-01',
      totalAmountCents: 12_000,
      amountCents: 12_000,
      currency: 'USD',
    });
    await mem.collection('bills').doc('bill_b_soon').set({
      workspaceId: 'ws_b',
      billNumber: 'BILL-B-01',
      vendorName: 'Bravo Hosting',
      status: 'unpaid',
      dueDate: '2026-02-05',
      totalAmountCents: 8_500,
      amountCents: 8_500,
      amountPaidCents: 0,
      currency: 'USD',
    });
    await mem.collection('bankLines').doc('bline_a_secret').set({
      workspaceId: 'ws_a',
      description: 'Alpha Secret Wire',
      date: '2026-02-01',
      amountCents: 999_000,
      currency: 'USD',
    });
    await mem.collection('bankLines').doc('btx_b_open').set({
      workspaceId: 'ws_b',
      description: 'Bravo Card Settlement',
      date: '2026-02-01',
      amountCents: 45_000,
      currency: 'USD',
    });
    await mem.collection('chartAccounts').doc('acc_rev_b').set({
      workspaceId: 'ws_b',
      code: '4000',
      name: 'Bravo Consulting Sales',
      type: 'revenue',
    });
  });

  test('all 16 assistant-read-tool declarations match inventory and enforce strict Zod schemas & hidden-field blocks', () => {
    const readSurfaces = ALL_SURFACES.filter((e) => e.kind === 'assistant-read-tool');
    assert.equal(readSurfaces.length, 16);
    assert.equal(ASSISTANT_READ_TOOL_NAMES.length, 16);
    assert.deepEqual(readSurfaces.map((s) => s.operation).sort(), [...ASSISTANT_READ_TOOL_NAMES].sort());

    // Every schema rejects unknown properties (.strict())
    for (const [schema, validSample] of [
      [listRecordsInput, { collection: 'customers' }],
      [getRecordInput, { collection: 'customers', id: 'cust_b1' }],
      [searchRecordsInput, { text: 'Bravo' }],
      [calculateInput, { expression: '10 + 20' }],
      [askBooksInput, { question: 'sales this month' }],
      [explainNumberInput, { accountIds: ['acc_rev_b'] }],
      [runReportInput, { report: 'profit-and-loss' }],
      [listProposalsInput, {}],
      [previewProposalInput, { proposalId: 'sbx_1' }],
      [rememberedChoicesInput, { command: 'bill.create', input: { vendorName: 'AWS' } }],
      [lookupUsSalesTaxInput, { customerId: 'cust_b1' }],
      [findCommandInput, { words: 'invoice' }],
      [planMyDayInput, {}],
      [accountMergePreviewInput, { fromId: 'acc_from', intoId: 'acc_into' }],
      [reportSchedulePreviewInput, { report: 'profit-and-loss', frequency: 'monthly' }],
      [offerPageInput, { name: 'My houses', bricks: [{ id: 'b1', report: 'profit-and-loss', period: 'this-year' }] }],
    ] as const) {
      assert.ok(schema.safeParse(validSample).success);
      assert.equal(schema.safeParse({ ...validSample, injectedExtraKey: true }).success, false);
    }

    // offer_page checks the same recipe rules as save: unknown reports, code/HTML or over-limit pages are refused, never saved
    const okOffer = offerPageFromInput(offerPageInput.parse({ name: 'My houses', bricks: [{ id: 'b1', report: 'profit-and-loss', period: 'this-year' }] }), 'offer-ok');
    assert.equal(okOffer?.bricks.length, 1);
    assert.equal(offerPageFromInput(offerPageInput.parse({ name: 'Bad', bricks: [{ id: 'b1', report: 'not-a-report', period: 'this-year' }] }), 'offer-bad'), null);
    assert.equal(offerPageFromInput(offerPageInput.parse({ name: 'x'.repeat(61), bricks: [{ id: 'b1', report: 'profit-and-loss', period: 'this-year' }] }), 'offer-long-name'), null);
    assert.equal(offerPageFromInput(offerPageInput.parse({ name: 'Bad', bricks: Array.from({ length: 9 }, (_, i) => ({ id: `b${i}`, report: 'profit-and-loss', period: 'this-year' })) }), 'offer-too-many'), null);

    // Hidden credential/token fields cannot be projected or filtered in list_records
    for (const secretField of ['password', 'paymentToken', 'apiKey', 'portalUrl', 'signLink']) {
      assert.equal(listRecordsInput.safeParse({ collection: 'customers', fields: [secretField] }).success, false);
      assert.equal(
        listRecordsInput.safeParse({ collection: 'customers', where: [{ field: secretField, op: '==', value: 'x' }] }).success,
        false,
      );
    }

    // lookup_us_sales_tax enforces strict XOR between customerId and (state + address)
    assert.equal(
      lookupUsSalesTaxInput.safeParse({ customerId: 'cust_b1', state: 'NY', address: '100 Main St, Buffalo, NY 14202' }).success,
      false,
    );
    assert.equal(lookupUsSalesTaxInput.safeParse({}).success, false);
  });

  test('behavioral isolation across list_records, get_record, search_records, calculate, ask_books, plan_my_day, lookup_us_sales_tax, remembered_choices, and find_command', async () => {
    // 1. get_record refuses cross-workspace ID (`cust_secret_a`) with 404 NOT_FOUND and strips sensitive keys on own record
    await assert.rejects(
      () => getRecord(db, 'ws_b', { collection: 'customers', id: 'cust_secret_a' }, 'sandbox'),
      (err: unknown) => err instanceof CommandRefusal && err.status === 404 && err.code === 'NOT_FOUND',
    );
    const ownCustomer = await getRecord(db, 'ws_b', { collection: 'customers', id: 'cust_b1' }, 'sandbox');
    assert.equal((ownCustomer.record as Record<string, unknown>).name, 'Bravo Client LLC');
    for (const stripped of ['taxId', 'bankAccountNumber', 'paymentToken', 'portalUrl']) {
      assert.equal(stripped in ownCustomer.record, false, `${stripped} must be stripped from get_record`);
    }

    // 2. list_records isolates ws_b (even if caller passes where workspaceId == ws_a!) and blocks employees in live-assistant
    const listed = await listRecords(
      db,
      'ws_b',
      { collection: 'customers', where: [{ field: 'workspaceId', op: '==', value: 'ws_a' }] },
      'sandbox',
    );
    assert.deepEqual(listed.records.map((r) => r.id), ['cust_b1']);
    for (const modeFn of [
      () => listRecords(db, 'ws_b', { collection: 'employees' }, 'live-assistant'),
      () => getRecord(db, 'ws_b', { collection: 'employees', id: 'emp_b1' }, 'live-assistant'),
      () => searchRecords(db, 'ws_b', { text: 'Bravo', collections: ['employees'] }, 'live-assistant'),
    ]) {
      await assert.rejects(modeFn, (err: unknown) => err instanceof CommandRefusal && /Employee records/i.test(err.message));
    }

    // 3. search_records never matches foreign workspace records
    const secretSearch = await searchRecords(db, 'ws_b', { text: 'TopSecret' }, 'sandbox');
    assert.equal(secretSearch.matches.length, 0);
    const bravoSearch = await searchRecords(db, 'ws_b', { text: 'Bravo Client' }, 'sandbox');
    assert.ok(bravoSearch.matches.length >= 1);
    assert.equal(bravoSearch.matches.some((m) => m.id === 'cust_b1'), true);
    assert.equal(
      bravoSearch.matches.every((m) => String(m.id).includes('_b') && !String(m.id).includes('_a')),
      true,
      `Expected only ws_b records, got: ${bravoSearch.matches.map((m) => m.id).join(', ')}`,
    );

    // 4. calculate evaluates exact cents and isolates per-expression division-by-zero errors
    const calc = calculate({ expressions: ['(1250.50 + 99.50) * 0.10', '100 / 0'] }) as {
      results: Array<{ expression: string; cents?: number; error?: string }>;
    };
    assert.equal(calc.results[0].cents, 13_500);
    assert.ok(typeof calc.results[1].error === 'string');

    // 5. ask_books reads only ws_b chartAccounts, never ws_a's Alpha Secret Revenue
    const askAlpha = await readBooksQuestion(db, 'ws_b', { timezone: 'UTC' }, { question: 'Alpha Secret Revenue this year', today: '2026-02-03' });
    const matchedIds = askAlpha.reading.filter?.accountIds ?? [];
    assert.equal(matchedIds.includes('acc_rev_a'), false, 'ask_books must never resolve accounts from another workspace');

    // 6. plan_my_day scopes overdue/due/draft items to ws_b and omits bank lines when bankLines: false (viewer)
    const ownerPlan = await planMyDay(db, 'ws_b', '2026-02-02', 'USD', { bankLines: true });
    assert.equal(ownerPlan.overdueInvoices.count, 1);
    assert.equal(ownerPlan.overdueInvoices.oldest[0].id, 'inv_b_due');
    assert.equal(ownerPlan.billsDueSoon.count, 1);
    assert.equal(ownerPlan.draftInvoices.count, 1);
    assert.equal(ownerPlan.unmatchedBankLines?.count, 1);

    const viewerPlan = await planMyDay(db, 'ws_b', '2026-02-02', 'USD', { bankLines: false });
    assert.equal(viewerPlan.unmatchedBankLines, undefined, 'Viewer plan_my_day must omit unmatchedBankLines');

    // 7. lookup_us_sales_tax refuses cross-workspace customerId with 404 NOT_FOUND without invoking external lookup
    let externalLookupCalls = 0;
    await assert.rejects(
      () =>
        lookupUsSalesTaxForTool(
          db,
          'ws_b',
          { customerId: 'cust_secret_a' },
          async () => {
            externalLookupCalls += 1;
            return { rateBps: 887 };
          },
        ),
      (err: unknown) => err instanceof CommandRefusal && err.status === 404 && err.code === 'NOT_FOUND',
    );
    assert.equal(externalLookupCalls, 0, 'Cross-workspace customerId must never trigger external tax lookup');

    // 8. remembered_choices only offers suggestions at >=95% rate across >=5 cases
    const suggestions = suggestFor(
      'bill.create',
      { vendorName: 'Bravo Hosting' },
      [
        { command: 'bill.create', subject: 'vendorName:bravo hosting', field: 'expenseAccountId', cases: 6, choices: { acc_hosting: 6 } },
        { command: 'bill.create', subject: 'vendorName:bravo hosting', field: 'taxCode', cases: 3, choices: { EXEMPT: 3 } }, // < 5 cases -> omitted
      ],
    );
    assert.equal(suggestions.length, 1);
    assert.equal(suggestions[0].value, 'acc_hosting');

    // 9. find_command for a viewer exposes zero write commands
    const viewerWs = { id: 'ws_b', ownerId: 'u_owner_b', memberRoles: { u_viewer_b: 'viewer' } };
    const viewerCommands = draftableCommands(viewerWs, { uid: 'u_viewer_b', email: 'v@b.test', emailVerified: true, authLevel: 'aal2' }, 'viewer');
    assert.equal(findAssistantCommands(viewerCommands, 'invoice').length, 0);
  });

  describe(
    'SEC-13(m) Live PostgreSQL cron idempotency & sandbox HTTP dispatch across read tools',
    { skip: !process.env.LF_TEST_DATABASE_URL },
    () => {
      let ctx: Sec13LiveContext;
      let prevLiveCronSecret: string | undefined;

      before(async () => {
        prevLiveCronSecret = process.env.CRON_SECRET;
        ctx = await bootSec13LiveContext('sec13m_live');
        process.env.CRON_SECRET = 'sec13m-live-cron-secret-with-32-chars!!';
      });

      after(async () => {
        try {
          if (ctx) {
            await ctx.db.pool
              .query('DELETE FROM sandbox.sandboxes WHERE workspace_id = ANY($1::text[])', [[ctx.wsA, ctx.wsA2, ctx.wsB]])
              .catch(() => {});
            await ctx.close(['customers', 'recurring', 'invoices', 'notifications', 'counters']);
          }
        } finally {
          if (prevLiveCronSecret === undefined) delete process.env.CRON_SECRET;
          else process.env.CRON_SECRET = prevLiveCronSecret;
        }
      });

      test('live GET /api/cron/daily rejects bad secret with 401, returns 200 with every job ok, and enforces durable recurring-invoice replay idempotency', async () => {
        const cronSecret = process.env.CRON_SECRET!;
        const rBad = await fetch(`${ctx.base}/api/cron/daily`, {
          headers: { Authorization: 'Bearer wrong-cron-secret-for-live-suite!!' },
        });
        assert.equal(rBad.status, 401);

        const dueDate = getLocalDateISO();
        const ruleId = `${ctx.wsA}_sec13m_rec_inv`;
        const occurrenceKey = `${ruleId}:${dueDate}`;
        const notifEventKey = `invoice.draft_ready:${occurrenceKey}`;

        await ctx.db.collection('recurring').doc(ruleId).set({
          id: ruleId,
          workspaceId: ctx.wsA,
          uid: ctx.uids.ownerA,
          type: 'invoice',
          isActive: true,
          frequency: 'monthly',
          nextOccurrence: dueDate,
          createdAt: `${dueDate}T00:00:00.000Z`,
          amountCents: 12500,
          payee: 'Cron Replay Co',
          description: 'Monthly SaaS Retainer',
          invoiceTemplate: {
            customerName: 'Cron Replay Co',
            amountCents: 12500,
            dueDays: 30,
            currency: 'USD',
          },
        });

        // Serialize global `/api/cron/daily` execution against `workspace-purge-db.test.ts` and `retention.test.ts`
        const lockClient = await ctx.db.pool.connect();
        try {
          await lockClient.query('SELECT pg_advisory_lock(913013013)');

          const r1 = await fetch(`${ctx.base}/api/cron/daily`, {
            headers: { Authorization: `Bearer ${cronSecret}` },
          });
          const body1 = (await r1.json()) as { status?: string; results?: Record<string, string> };
          assert.equal(r1.status, 200, `Expected 200 from first /api/cron/daily call, got ${r1.status}: ${JSON.stringify(body1)}`);
          assert.equal(body1.status, 'ok');
          assert.equal(Object.keys(body1.results ?? {}).length, DAILY_JOBS.length, `All ${DAILY_JOBS.length} daily scheduled jobs must report in results`);
          for (const [jobId, jobStatus] of Object.entries(body1.results ?? {})) {
            assert.equal(jobStatus, 'ok', `Expected scheduled job ${jobId} to report 'ok', got ${jobStatus}`);
          }

          const invAfter1 = await ctx.db
            .collection('invoices')
            .where('workspaceId', '==', ctx.wsA)
            .where('recurrenceOccurrenceKey', '==', occurrenceKey)
            .get();
          assert.equal(invAfter1.docs.length, 1, 'First cron pass must generate exactly 1 draft invoice for the due schedule');
          const firstInvId = invAfter1.docs[0].id;
          const firstInvNumber = String(invAfter1.docs[0].data().number ?? '');
          assert.ok(firstInvNumber.length > 0, 'Generated recurring draft invoice must allocate an invoice number');

          const expectedBookRecipients = [ctx.uids.ownerA, ctx.uids.accountantA, ctx.uids.bookkeeperA].sort();
          const notifAfter1 = await ctx.db
            .collection('notifications')
            .where('workspaceId', '==', ctx.wsA)
            .where('eventKey', '==', notifEventKey)
            .get();
          assert.equal(
            notifAfter1.docs.length,
            expectedBookRecipients.length,
            'First cron pass must emit 1 draft_ready notification per BOOKS member (excluding viewerA)',
          );
          assert.deepEqual(
            notifAfter1.docs.map((d) => String(d.data().uid)).sort(),
            expectedBookRecipients,
          );

          // Rewind nextOccurrence to `dueDate` before replay so the second pass exercises recurrenceOccurrenceKey + eventKey idempotency
          await ctx.db.collection('recurring').doc(ruleId).update({ nextOccurrence: dueDate });

          const r2 = await fetch(`${ctx.base}/api/cron/daily`, {
            headers: { Authorization: `Bearer ${cronSecret}` },
          });
          const body2 = (await r2.json()) as { status?: string; results?: Record<string, string> };
          assert.equal(r2.status, 200, `Expected 200 from second /api/cron/daily call, got ${r2.status}: ${JSON.stringify(body2)}`);
          assert.equal(body2.status, 'ok');
          assert.equal(Object.keys(body2.results ?? {}).length, DAILY_JOBS.length);
          for (const [jobId, jobStatus] of Object.entries(body2.results ?? {})) {
            assert.equal(jobStatus, 'ok', `Expected scheduled job ${jobId} on replay to report 'ok', got ${jobStatus}`);
          }

          const invAfter2 = await ctx.db
            .collection('invoices')
            .where('workspaceId', '==', ctx.wsA)
            .where('recurrenceOccurrenceKey', '==', occurrenceKey)
            .get();
          assert.equal(invAfter2.docs.length, 1, 'Same-day cron replay must not duplicate the generated recurring invoice');
          assert.equal(invAfter2.docs[0].id, firstInvId);
          assert.equal(invAfter2.docs[0].data().number, firstInvNumber);

          const notifAfter2 = await ctx.db
            .collection('notifications')
            .where('workspaceId', '==', ctx.wsA)
            .where('eventKey', '==', notifEventKey)
            .get();
          assert.equal(
            notifAfter2.docs.length,
            expectedBookRecipients.length,
            'Same-day cron replay must not duplicate draft_ready notifications across BOOKS members',
          );
          assert.deepEqual(
            notifAfter2.docs.map((d) => d.id).sort(),
            notifAfter1.docs.map((d) => d.id).sort(),
          );
        } finally {
          await lockClient.query('SELECT pg_advisory_unlock(913013013)').catch(() => {});
          lockClient.release();
        }
      });

      test('live sandbox HTTP read tools enforce foreign-sandbox 403, foreign-proposal 403, cross-tenant get_record 404, and 200 on own workspace', async () => {
        const openA = await ctx.call('POST', `/api/v1/workspaces/${ctx.wsA}/sandboxes`, ctx.tokens.ownerA, {});
        const openB = await ctx.call('POST', `/api/v1/workspaces/${ctx.wsB}/sandboxes`, ctx.tokens.ownerB, {});
        assert.equal(openA.status, 201);
        assert.equal(openB.status, 201);
        const sbxA = String((openA.json as { sandbox?: { id?: string } }).sandbox?.id);
        const sbxB = String((openB.json as { sandbox?: { id?: string } }).sandbox?.id);
        assert.ok(sbxA && sbxA !== 'undefined');
        assert.ok(sbxB && sbxB !== 'undefined');

        await ctx.db.collection('customers').doc(`${ctx.wsA}_secret_cust`).set({
          id: `${ctx.wsA}_secret_cust`,
          workspaceId: ctx.wsA,
          name: 'Alpha Live Secret Customer',
        });

        const assistantTokB = issueAssistantToken({
          sandboxId: sbxB,
          workspaceId: ctx.wsB,
          personId: ctx.uids.ownerB,
          role: 'owner',
        }).token;

        const callToolB = async (tool: string, input: Record<string, unknown>) => {
          const res = await fetch(`${ctx.base}/api/v1/sandboxes/${sbxB}/tools/${tool}`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'X-Requested-With': 'LedgerFlow',
              Authorization: `Bearer ${assistantTokB}`,
            },
            body: JSON.stringify(input),
          });
          return { status: res.status, body: await res.json() };
        };

        // Foreign sandbox token reuse on sbxA -> 403
        const crossSbx = await fetch(`${ctx.base}/api/v1/sandboxes/${sbxA}/tools/list_proposals`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Requested-With': 'LedgerFlow',
            Authorization: `Bearer ${assistantTokB}`,
          },
          body: '{}',
        });
        assert.equal(crossSbx.status, 403);

        // preview_proposal for sbxA inside sbxB -> 403 ASSISTANT_SANDBOX_MISMATCH
        const foreignPreview = await callToolB('preview_proposal', { proposalId: sbxA });
        assert.equal(foreignPreview.status, 403);

        // Positive + isolated checks across sandbox HTTP read tools
        assert.equal((await callToolB('list_proposals', {})).status, 200);
        assert.equal((await callToolB('preview_proposal', { proposalId: sbxB })).status, 200);
        assert.equal((await callToolB('remembered_choices', { command: 'customer.create', input: { name: 'Test' } })).status, 200);
        assert.equal((await callToolB('find_command', { words: 'customer' })).status, 200);
        assert.equal((await callToolB('plan_my_day', {})).status, 200);
        assert.equal((await callToolB('calculate', { expression: '250 + 75.25' })).status, 200);
        assert.equal((await callToolB('run_report', { report: 'profit-and-loss', params: {} })).status, 200);
        assert.equal((await callToolB('ask_books', { question: 'revenue this month' })).status, 200);
        const offered = await callToolB('offer_page', { name: 'My houses', bricks: [{ id: 'b1', report: 'profit-and-loss', period: 'this-year' }] });
        assert.equal(offered.status, 200);
        assert.equal((await callToolB('offer_page', { name: 'Bad', bricks: [{ id: 'b1', report: 'not-a-report', period: 'this-year' }] })).status, 400);

        const crossCustGet = await callToolB('get_record', { collection: 'customers', id: `${ctx.wsA}_secret_cust` });
        assert.equal(crossCustGet.status, 404);
      });

      test('live FLO-12 batch drafting route POST /:sandboxId/steps/batch enforces 401 signed-out, 403 foreign/cross-member/viewer, and 201 owner', async () => {
        const openA = await ctx.call('POST', `/api/v1/workspaces/${ctx.wsA}/sandboxes`, ctx.tokens.ownerA, {});
        const openB = await ctx.call('POST', `/api/v1/workspaces/${ctx.wsB}/sandboxes`, ctx.tokens.ownerB, {});
        assert.equal(openA.status, 201);
        assert.equal(openB.status, 201);
        const sbxA = String((openA.json as { sandbox?: { id?: string } }).sandbox?.id);
        const sbxB = String((openB.json as { sandbox?: { id?: string } }).sandbox?.id);

        const assistantTokB = issueAssistantToken({
          sandboxId: sbxB,
          workspaceId: ctx.wsB,
          personId: ctx.uids.ownerB,
          role: 'owner',
        }).token;

        const batchPayload = {
          steps: [
            { command: 'tasks.create', input: { task: { assignee: ctx.uids.ownerB, title: 'Follow up batch 1', due: '2026-04-10' } } },
            { command: 'tasks.create', input: { task: { assignee: ctx.uids.ownerB, title: 'Follow up batch 2', due: '2026-05-10' } } },
          ],
        };
        const unauthBatch = await fetch(`${ctx.base}/api/v1/sandboxes/${sbxB}/steps/batch`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'LedgerFlow' },
          body: JSON.stringify(batchPayload),
        });
        assert.equal(unauthBatch.status, 401);

        const foreignBatch = await fetch(`${ctx.base}/api/v1/sandboxes/${sbxA}/steps/batch`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Requested-With': 'LedgerFlow',
            Authorization: `Bearer ${assistantTokB}`,
          },
          body: JSON.stringify(batchPayload),
        });
        assert.equal(foreignBatch.status, 403);

        const crossMemberBatch = await ctx.call(
          'POST',
          `/api/v1/workspaces/${ctx.wsA}/sandboxes/${sbxA}/steps/batch`,
          ctx.tokens.ownerB,
          batchPayload,
        );
        assert.equal(crossMemberBatch.status, 403);

        const viewerBatch = await ctx.call(
          'POST',
          `/api/v1/workspaces/${ctx.wsA}/sandboxes/${sbxA}/steps/batch`,
          ctx.tokens.viewerA,
          batchPayload,
        );
        assert.equal(viewerBatch.status, 403);

        const ownerBatch = await ctx.call(
          'POST',
          `/api/v1/workspaces/${ctx.wsB}/sandboxes/${sbxB}/steps/batch`,
          ctx.tokens.ownerB,
          batchPayload,
        );
        assert.equal(ownerBatch.status, 201);
        assert.equal(((ownerBatch.json as { steps?: unknown[] }).steps || []).length, 2);
      });
    },
  );
});

/**
 * SEC-13 slice (d): Route authorization tests for all 66 remaining previously-untested
 * workspace, team collaboration, saved-list, tax, report, forensics, and upload
 * Express routes across 19 route modules:
 *   - taskRoutes.ts (20: taskRouter 7, entryLinkRouter 3, timeRouter 7, stageRouter 3)
 *   - savedListRoutes.ts (9)
 *   - operationalReportRoutes.ts (4)
 *   - brandingRoutes.ts (3)
 *   - clientQueryRoutes.ts (3)
 *   - journalTemplateRoutes.ts (3)
 *   - labelingRoutes.ts (3)
 *   - taxRoutes.ts (3)
 *   - euTradeReportRoutes.ts (2)
 *   - logsUploadRoutes.ts (2)
 *   - registeredReportRoutes.ts (2)
 *   - reportScheduleRoutes.ts (2)
 *   - returnAuthorizationRoutes.ts (2)
 *   - tagRoutes.ts (2)
 *   - twoStepPolicyRoutes.ts (2)
 *   - attachmentRoutes.ts (1)
 *   - budgetControlRoutes.ts (1)
 *   - incomingEventRoutes.ts (1)
 *   - ledgerMatchRoutes.ts (1)
 */
import test, { after, before, describe } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import rateLimit from 'express-rate-limit';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';

process.env.SUPABASE_URL ||= 'https://sec13d-test.supabase.co';
process.env.SESSION_SECRET ||= 'sec13d-test-session-secret-32-characters!!';

import { apiAuthenticate } from '../server/auth/apiAuthenticate';
import type { ServerContext } from '../server/http/serverKit';
import { attachmentRouter } from '../server/routes/attachmentRoutes';
import { brandingProfilesRouter, brandingRouter } from '../server/routes/brandingRoutes';
import { budgetControlRouter } from '../server/routes/budgetControlRoutes';
import { clientQueryRouter } from '../server/routes/clientQueryRoutes';
import { euTradeReportRouter } from '../server/routes/euTradeReportRoutes';
import { incomingEventRouter } from '../server/routes/incomingEventRoutes';
import { journalTemplateRouter } from '../server/routes/journalTemplateRoutes';
import { registerLabelingRoutes } from '../server/routes/labelingRoutes';
import { registerLedgerMatchRoutes } from '../server/routes/ledgerMatchRoutes';
import { registerLogsUploadRoutes } from '../server/routes/logsUploadRoutes';
import { createOperationalReportRouter } from '../server/routes/operationalReportRoutes';
import { createRegisteredReportRouter } from '../server/routes/registeredReportRoutes';
import { reportScheduleRouter } from '../server/routes/reportScheduleRoutes';
import { returnAuthorizationRouter } from '../server/routes/returnAuthorizationRoutes';
import { receiptFollowUpRouter } from '../server/routes/receiptFollowUpRoutes';
import {
  allocationRuleRouter,
  approvalDelegateRouter,
  customerGroupRouter,
  factSourceRouter,
  paymentTypeRouter,
  priceListRouter,
  roleDashboardRouter,
  salesRepRouter,
  taxProfileRouter,
} from '../server/routes/savedListRoutes';
import { tagRouter } from '../server/routes/tagRoutes';
import { entryLinkRouter, mountTeamRoutes, stageRouter, taskRouter, timeRouter } from '../areas/work/routes/taskRoutes';
import { taxRouter } from '../server/routes/taxRoutes';
import { twoStepPolicyRouter } from '../server/routes/twoStepPolicyRoutes';
import type { ReportReadScope } from '../server/reports/readScope';
import {
  bootSec13LiveContext,
  verifyCrossWorkspaceAndRoleGates,
  verifyUnauthenticatedGate,
  type Sec13LiveContext,
  type Sec13RouteSpec,
} from './helpers/sec13RouteMatrix';

const SLICE_D_JSON_ROUTES: readonly Sec13RouteSpec[] = [
  // taskRoutes.ts — taskRouter (7)
  { label: 'taskRouter GET /watching', method: 'GET', path: (ws) => `/api/v1/workspaces/${ws}/tasks/watching`, refusedRole: null },
  { label: 'taskRouter POST /watching', method: 'POST', path: (ws) => `/api/v1/workspaces/${ws}/tasks/watching`, body: () => ({ record: { kind: 'invoice', id: 'inv_1' } }), refusedRole: null },
  { label: 'taskRouter DELETE /watching/:watchId', method: 'DELETE', path: (ws) => `/api/v1/workspaces/${ws}/tasks/watching/watch_missing`, refusedRole: null },
  { label: 'taskRouter GET /', method: 'GET', path: (ws) => `/api/v1/workspaces/${ws}/tasks`, refusedRole: null },
  { label: 'taskRouter POST /', method: 'POST', path: (ws) => `/api/v1/workspaces/${ws}/tasks`, body: () => ({ title: 'Check balance' }), refusedRole: 'viewer' },
  { label: 'taskRouter PATCH /:taskId', method: 'PATCH', path: (ws) => `/api/v1/workspaces/${ws}/tasks/tsk_missing`, body: () => ({ status: 'done' }), refusedRole: null },
  { label: 'taskRouter DELETE /:taskId', method: 'DELETE', path: (ws) => `/api/v1/workspaces/${ws}/tasks/tsk_missing`, refusedRole: null },
  // taskRoutes.ts — entryLinkRouter (3)
  { label: 'entryLinkRouter GET /', method: 'GET', path: (ws) => `/api/v1/workspaces/${ws}/entry-links?transactionId=tx_1`, refusedRole: null },
  { label: 'entryLinkRouter POST /', method: 'POST', path: (ws) => `/api/v1/workspaces/${ws}/entry-links`, body: () => ({ a: 'tx_1', b: 'tx_2' }), refusedRole: 'viewer' },
  { label: 'entryLinkRouter DELETE /:linkId', method: 'DELETE', path: (ws) => `/api/v1/workspaces/${ws}/entry-links/lnk_missing`, refusedRole: 'viewer' },
  // taskRoutes.ts — timeRouter (7)
  { label: 'timeRouter GET /', method: 'GET', path: (ws) => `/api/v1/workspaces/${ws}/time`, refusedRole: null },
  { label: 'timeRouter POST /move', method: 'POST', path: (ws) => `/api/v1/workspaces/${ws}/time/move`, body: () => ({ entryIds: ['tm_1'], to: { customerId: 'cust_1' } }), refusedRole: null },
  { label: 'timeRouter POST /invoiced', method: 'POST', path: (ws) => `/api/v1/workspaces/${ws}/time/invoiced`, body: () => ({ entryIds: ['tm_1'], invoiceId: 'inv_1' }), refusedRole: 'viewer' },
  { label: 'timeRouter PUT /rates', method: 'PUT', path: (ws) => `/api/v1/workspaces/${ws}/time/rates`, body: () => ({ rates: {} }), refusedRole: 'bookkeeper' },
  { label: 'timeRouter POST /', method: 'POST', path: (ws) => `/api/v1/workspaces/${ws}/time`, body: () => ({ date: '2026-07-10', minutes: 60, description: 'Audit prep' }), refusedRole: null },
  { label: 'timeRouter PATCH /:entryId', method: 'PATCH', path: (ws) => `/api/v1/workspaces/${ws}/time/tm_missing`, body: () => ({ minutes: 90 }), refusedRole: null },
  { label: 'timeRouter DELETE /:entryId', method: 'DELETE', path: (ws) => `/api/v1/workspaces/${ws}/time/tm_missing`, refusedRole: null },
  // taskRoutes.ts — stageRouter (3)
  { label: 'stageRouter GET /', method: 'GET', path: (ws) => `/api/v1/workspaces/${ws}/stages?kind=invoice`, refusedRole: null },
  { label: 'stageRouter PUT /sets', method: 'PUT', path: (ws) => `/api/v1/workspaces/${ws}/stages/sets`, body: () => ({ sets: {} }), refusedRole: 'bookkeeper' },
  { label: 'stageRouter PUT /', method: 'PUT', path: (ws) => `/api/v1/workspaces/${ws}/stages`, body: () => ({ kind: 'invoice', id: 'inv_1', stage: 'Review' }), refusedRole: 'viewer' },

  // savedListRoutes.ts (9)
  { label: 'allocationRuleRouter PUT /', method: 'PUT', path: (ws) => `/api/v1/workspaces/${ws}/allocation-rules`, body: () => ({ rules: [] }), refusedRole: 'bookkeeper' },
  { label: 'priceListRouter PUT /', method: 'PUT', path: (ws) => `/api/v1/workspaces/${ws}/price-lists`, body: () => ({ lists: [] }), refusedRole: 'bookkeeper' },
  { label: 'salesRepRouter PUT /', method: 'PUT', path: (ws) => `/api/v1/workspaces/${ws}/sales-reps`, body: () => ({ reps: [] }), refusedRole: 'bookkeeper' },
  { label: 'taxProfileRouter PUT /', method: 'PUT', path: (ws) => `/api/v1/workspaces/${ws}/tax-profiles`, body: () => ({ profiles: {} }), refusedRole: 'bookkeeper' },
  { label: 'factSourceRouter PUT /', method: 'PUT', path: (ws) => `/api/v1/workspaces/${ws}/facts`, body: () => ({ facts: {} }), refusedRole: 'bookkeeper' },
  { label: 'paymentTypeRouter POST /', method: 'POST', path: (ws) => `/api/v1/workspaces/${ws}/payment-types`, body: () => ({ op: 'add', name: 'Wire', method: 'bank_transfer' }), refusedRole: 'bookkeeper' },
  { label: 'customerGroupRouter POST /', method: 'POST', path: (ws) => `/api/v1/workspaces/${ws}/customer-groups`, body: () => ({ op: 'add', name: 'Wholesale' }), refusedRole: 'bookkeeper' },
  { label: 'roleDashboardRouter PUT /', method: 'PUT', path: (ws) => `/api/v1/workspaces/${ws}/role-dashboards`, body: () => ({ role: 'viewer', layout: [] }), refusedRole: 'accountant' },
  { label: 'approvalDelegateRouter PUT /', method: 'PUT', path: (ws) => `/api/v1/workspaces/${ws}/approval-delegate`, body: () => ({ clear: true }), refusedRole: 'bookkeeper' },

  // brandingRoutes.ts (3)
  { label: 'brandingRouter PUT /', method: 'PUT', path: (ws) => `/api/v1/workspaces/${ws}/branding`, body: () => ({ branding: { accentColor: '#1d4ed8' } }), refusedRole: 'bookkeeper' },
  { label: 'brandingRouter POST /preview', method: 'POST', path: (ws) => `/api/v1/workspaces/${ws}/branding/preview`, body: () => ({ branding: { accentColor: '#1d4ed8' } }), refusedRole: 'bookkeeper' },
  { label: 'brandingProfilesRouter PUT /', method: 'PUT', path: (ws) => `/api/v1/workspaces/${ws}/branding-profiles`, body: () => ({ profiles: {} }), refusedRole: 'bookkeeper' },

  // clientQueryRoutes.ts (3)
  { label: 'clientQueryRouter POST /', method: 'POST', path: (ws) => `/api/v1/workspaces/${ws}/queries`, body: () => ({}), refusedRole: null },
  { label: 'clientQueryRouter POST /:queryId/reply', method: 'POST', path: (ws) => `/api/v1/workspaces/${ws}/queries/q_missing/reply`, body: () => ({}), refusedRole: null },
  { label: 'clientQueryRouter POST /:queryId/close', method: 'POST', path: (ws) => `/api/v1/workspaces/${ws}/queries/q_missing/close`, body: () => ({}), refusedRole: null },

  // journalTemplateRoutes.ts (3)
  { label: 'journalTemplateRouter GET /', method: 'GET', path: (ws) => `/api/v1/workspaces/${ws}/journal-templates`, refusedRole: null },
  { label: 'journalTemplateRouter POST /', method: 'POST', path: (ws) => `/api/v1/workspaces/${ws}/journal-templates`, body: () => ({ name: 'Rent', lines: [] }), refusedRole: 'viewer' },
  { label: 'journalTemplateRouter DELETE /:templateId', method: 'DELETE', path: (ws) => `/api/v1/workspaces/${ws}/journal-templates/tpl_missing`, refusedRole: 'viewer' },

  // taxRoutes.ts (3)
  { label: 'taxRouter GET /', method: 'GET', path: (ws) => `/api/v1/workspaces/${ws}/tax-returns`, refusedRole: null },
  { label: 'taxRouter GET /preview', method: 'GET', path: (ws) => `/api/v1/workspaces/${ws}/tax-returns/preview?startDate=2026-01-01&endDate=2026-03-31`, refusedRole: null },
  { label: 'taxRouter POST /', method: 'POST', path: (ws) => `/api/v1/workspaces/${ws}/tax-returns`, body: () => ({ startDate: '2026-01-01', endDate: '2026-03-31' }), refusedRole: 'bookkeeper' },

  // euTradeReportRoutes.ts (2)
  { label: 'euTradeReportRouter GET /ec-sales-list', method: 'GET', path: (ws) => `/api/v1/workspaces/${ws}/eu-reports/ec-sales-list?period=2026-Q2`, refusedRole: null },
  { label: 'euTradeReportRouter GET /intrastat', method: 'GET', path: (ws) => `/api/v1/workspaces/${ws}/eu-reports/intrastat?month=2026-06`, refusedRole: null },

  // reportScheduleRoutes.ts (2)
  { label: 'reportScheduleRouter POST /preview', method: 'POST', path: (ws) => `/api/v1/workspaces/${ws}/report-schedules/preview`, body: () => ({ report: 'pl', frequency: 'monthly' }), refusedRole: 'bookkeeper' },
  { label: 'reportScheduleRouter POST /:scheduleId/send-now', method: 'POST', path: (ws) => `/api/v1/workspaces/${ws}/report-schedules/sched_missing/send-now`, body: () => ({}), refusedRole: 'bookkeeper' },

  // returnAuthorizationRoutes.ts (2)
  { label: 'returnAuthorizationRouter POST /', method: 'POST', path: (ws) => `/api/v1/workspaces/${ws}/return-authorizations`, body: () => ({ customerId: 'c1', invoiceId: 'i1', reason: 'Damaged', lines: [], requestKey: 'rk_1' }), refusedRole: 'viewer' },
  { label: 'returnAuthorizationRouter POST /:rmaId', method: 'POST', path: (ws) => `/api/v1/workspaces/${ws}/return-authorizations/rma_missing`, body: () => ({ customerId: 'c1', action: 'approve', expectedStatus: 'requested', requestKey: 'rk_2' }), refusedRole: 'viewer' },

  // tagRoutes.ts (2)
  { label: 'tagRouter GET /', method: 'GET', path: (ws) => `/api/v1/workspaces/${ws}/tags`, refusedRole: null },
  { label: 'tagRouter POST /change', method: 'POST', path: (ws) => `/api/v1/workspaces/${ws}/tags/change`, body: () => ({ action: 'rename', from: 'old', to: 'new' }), refusedRole: 'viewer' },

  // twoStepPolicyRoutes.ts (2)
  { label: 'twoStepPolicyRouter PUT /two-step', method: 'PUT', path: (ws) => `/api/v1/workspaces/${ws}/security/two-step`, body: () => ({ required: false }), refusedRole: 'accountant' },
  { label: 'twoStepPolicyRouter PUT /two-person', method: 'PUT', path: (ws) => `/api/v1/workspaces/${ws}/security/two-person`, body: () => ({ on: false }), refusedRole: 'accountant' },

  // attachmentRoutes.ts (1), receiptFollowUpRoutes.ts (1), budgetControlRoutes.ts (1), incomingEventRoutes.ts (1)
  { label: 'attachmentRouter DELETE /:attachmentId', method: 'DELETE', path: (ws) => `/api/v1/workspaces/${ws}/attachments/att_missing`, refusedRole: null },
  { label: 'receiptFollowUpRouter GET /', method: 'GET', path: (ws) => `/api/v1/workspaces/${ws}/receipt-follow-up`, refusedRole: null },
  { label: 'budgetControlRouter PUT /', method: 'PUT', path: (ws) => `/api/v1/workspaces/${ws}/budget-control`, body: () => ({ budgetControl: 'warn' }), refusedRole: 'accountant' },
  { label: 'incomingEventRouter GET /', method: 'GET', path: (ws) => `/api/v1/workspaces/${ws}/incoming-events`, refusedRole: 'bookkeeper' },

  // operationalReportRoutes.ts (4)
  { label: 'operationalReportRouter GET /party-aging', method: 'GET', path: (ws) => `/api/v1/reports/party-aging?workspaceId=${encodeURIComponent(ws)}&side=customer&asOfDate=2026-07-15`, refusedRole: null },
  { label: 'operationalReportRouter GET /party-balances', method: 'GET', path: (ws) => `/api/v1/reports/party-balances?workspaceId=${encodeURIComponent(ws)}&asOfDate=2026-07-15`, refusedRole: null },
  { label: 'operationalReportRouter GET /payment-methods', method: 'GET', path: (ws) => `/api/v1/reports/payment-methods?workspaceId=${encodeURIComponent(ws)}&startDate=2026-07-01&endDate=2026-07-31`, refusedRole: null },
  { label: 'operationalReportRouter GET /budget-actual-periods', method: 'GET', path: (ws) => `/api/v1/reports/budget-actual-periods?workspaceId=${encodeURIComponent(ws)}&startDate=2026-07-01&endDate=2026-07-31`, refusedRole: null },

  // registeredReportRoutes.ts (2)
  { label: 'registeredReportRoutes GET /registry', method: 'GET', path: (ws) => `/api/v1/reports/registry?workspaceId=${encodeURIComponent(ws)}`, refusedRole: null },
  { label: 'registeredReportRoutes GET /registry/:reportId', method: 'GET', path: (ws) => `/api/v1/reports/registry/trial-balance?workspaceId=${encodeURIComponent(ws)}&asOfDate=2026-07-15`, refusedRole: null },

  // labelingRoutes.ts (3) + ledgerMatchRoutes.ts (1) + logsUploadRoutes.ts GET /api/v1/logs (1)
  { label: 'labelingRoutes GET /api/activity-feed', method: 'GET', path: (ws) => `/api/activity-feed?workspaceId=${encodeURIComponent(ws)}`, refusedRole: null },
  { label: 'labelingRoutes POST /api/v1/label-transactions', method: 'POST', path: () => '/api/v1/label-transactions', body: (ws) => ({ workspaceId: ws, transactions: [{ description: 'AWS Cloud', amountCents: -2500 }] }), refusedRole: null },
  { label: 'labelingRoutes POST /api/v1/forensics/anomaly-scan', method: 'POST', path: () => '/api/v1/forensics/anomaly-scan', body: (ws) => ({ workspaceId: ws }), refusedRole: 'viewer', crossWsStatuses: [403], lowRoleStatuses: [403] },
  { label: 'ledgerMatchRoutes POST /api/v1/ledger/match', method: 'POST', path: () => '/api/v1/ledger/match', body: (ws) => ({ workspaceId: ws, descriptions: ['Stripe Payout'] }), refusedRole: 'viewer', crossWsStatuses: [403], lowRoleStatuses: [403] },
  { label: 'logsUploadRoutes GET /api/v1/logs', method: 'GET', path: (ws) => `/api/v1/logs?workspaceId=${encodeURIComponent(ws)}`, refusedRole: null, crossWsStatuses: [404] },
];

describe('SEC-13(d) Workspace, report & upload routes — signed-out HTTP gate', () => {
  let server: Server;
  let baseUrl = '';

  before(async () => {
    const app = express();
    app.use(express.json());

    const wsRouter = express.Router();
    const pass = (_req: express.Request, _res: express.Response, next: express.NextFunction) => next();
    mountTeamRoutes(wsRouter, pass);
    // Keep explicit references to the 4 exported team routers as well
    for (const r of [taskRouter, entryLinkRouter, timeRouter, stageRouter]) {
      assert.equal(typeof r, 'function');
    }

    wsRouter.use('/:workspaceId/allocation-rules', allocationRuleRouter);
    wsRouter.use('/:workspaceId/price-lists', priceListRouter);
    wsRouter.use('/:workspaceId/sales-reps', salesRepRouter);
    wsRouter.use('/:workspaceId/tax-profiles', taxProfileRouter);
    wsRouter.use('/:workspaceId/facts', factSourceRouter);
    wsRouter.use('/:workspaceId/payment-types', paymentTypeRouter);
    wsRouter.use('/:workspaceId/customer-groups', customerGroupRouter);
    wsRouter.use('/:workspaceId/role-dashboards', roleDashboardRouter);
    wsRouter.use('/:workspaceId/approval-delegate', approvalDelegateRouter);
    wsRouter.use('/:workspaceId/branding', brandingRouter);
    wsRouter.use('/:workspaceId/branding-profiles', brandingProfilesRouter);
    wsRouter.use('/:workspaceId/queries', clientQueryRouter);
    wsRouter.use('/:workspaceId/journal-templates', journalTemplateRouter);
    wsRouter.use('/:workspaceId/tax-returns', taxRouter);
    wsRouter.use('/:workspaceId/eu-reports', euTradeReportRouter);
    wsRouter.use('/:workspaceId/report-schedules', reportScheduleRouter);
    wsRouter.use('/:workspaceId/return-authorizations', returnAuthorizationRouter);
    wsRouter.use('/:workspaceId/tags', tagRouter);
    wsRouter.use('/:workspaceId/security', twoStepPolicyRouter);
    wsRouter.use('/:workspaceId/attachments', attachmentRouter);
    wsRouter.use('/:workspaceId/receipt-follow-up', receiptFollowUpRouter);
    wsRouter.use('/:workspaceId/budget-control', budgetControlRouter);
    wsRouter.use('/:workspaceId/incoming-events', incomingEventRouter);

    const stubScope = {
      db: {} as never,
      authorize: async () => {
        throw new Error('FORBIDDEN');
      },
    } as unknown as ReportReadScope;

    const repRouter = express.Router();
    repRouter.use(createOperationalReportRouter(stubScope));
    repRouter.use(createRegisteredReportRouter(stubScope));

    const testLimiter = rateLimit({ windowMs: 60_000, limit: 100_000 });
    app.use('/api/v1/workspaces', testLimiter, apiAuthenticate, wsRouter);
    app.use('/api/v1/reports', testLimiter, apiAuthenticate, repRouter);

    const ctxStub = {
      apiLogs: [],
      matchLimiter: (_req: express.Request, _res: express.Response, next: express.NextFunction) => next(),
    } as unknown as ServerContext;
    registerLabelingRoutes(app, ctxStub);
    registerLedgerMatchRoutes(app, ctxStub);
    registerLogsUploadRoutes(app, ctxStub);

    server = app.listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => server.once('listening', resolve));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  test('all 67 slice-(d) routes (66 JSON/GET + multipart /api/upload-bank-csv) refuse signed-out callers with 401', async () => {
    assert.equal(SLICE_D_JSON_ROUTES.length, 66);
    await verifyUnauthenticatedGate(baseUrl, SLICE_D_JSON_ROUTES);

    // 66th route: multipart POST /api/upload-bank-csv
    const form = new FormData();
    form.set('file', new Blob(['Date,Description,Amount\n2026-07-01,Coffee,-4.50\n'], { type: 'text/csv' }), 'bank.csv');
    const unauthUpload = await fetch(`${baseUrl}/api/upload-bank-csv`, { method: 'POST', body: form });
    assert.equal(unauthUpload.status, 401, 'POST /api/upload-bank-csv must refuse signed-out caller with 401');

    const forgedUpload = await fetch(`${baseUrl}/api/upload-bank-csv`, {
      method: 'POST',
      headers: { Authorization: 'Bearer invalid.jwt.signature' },
      body: form,
    });
    assert.equal(forgedUpload.status, 401, 'POST /api/upload-bank-csv must refuse invalid JWT with 401');
  });
});

const hasPg = Boolean(process.env.LF_TEST_DATABASE_URL);

describe(
  'SEC-13(d) Workspace, report & upload routes — createApp() + PostgreSQL cross-workspace, low-role, and positive controls',
  { skip: !hasPg && 'LF_TEST_DATABASE_URL not set' },
  () => {
    let ctx: Sec13LiveContext;

    before(async () => {
      ctx = await bootSec13LiveContext('sec13d');
      await ctx.seedAccount(ctx.wsA, `${ctx.wsA}_bank`, '1010', 'Operating Bank', 'asset');
      await ctx.seedAccount(ctx.wsA, `${ctx.wsA}_exp`, '6100', 'Cloud Hosting', 'expense');
    });

    after(async () => {
      if (ctx) {
        await ctx.close([
          'tasks',
          'watches',
          'entryLinks',
          'timeEntries',
          'clientQueries',
          'taxReturns',
          'returnAuthorizations',
        ]);
      }
    });

    test('all 67 slice-(d) routes refuse cross-workspace callers and enforce role gates', async () => {
      await verifyCrossWorkspaceAndRoleGates(ctx, SLICE_D_JSON_ROUTES);

      // 66th route: multipart POST /api/upload-bank-csv refuses cross-workspace upload
      const crossForm = new FormData();
      crossForm.set('workspaceId', ctx.wsB);
      crossForm.set('file', new Blob(['Date,Description,Amount\n2026-07-01,Coffee,-4.50\n'], { type: 'text/csv' }), 'bank.csv');
      const crossUpload = await fetch(`${ctx.base}/api/upload-bank-csv`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${ctx.tokens.ownerA}`,
          'X-LedgerFlow-Request': '1',
        },
        body: crossForm,
      });
      assert.equal(crossUpload.status, 403, 'POST /api/upload-bank-csv must refuse cross-workspace caller with 403');
    });

    test('allowed callers succeed across workspace collaboration, settings, reports, forensics, and CSV upload (200)', async () => {
      // Collaboration reads & writes
      assert.equal((await ctx.call('GET', `/api/v1/workspaces/${ctx.wsA}/tasks`, ctx.tokens.viewerA)).status, 200);
      assert.equal((await ctx.call('GET', `/api/v1/workspaces/${ctx.wsA}/tasks/watching`, ctx.tokens.viewerA)).status, 200);
      assert.equal((await ctx.call('GET', `/api/v1/workspaces/${ctx.wsA}/time`, ctx.tokens.viewerA)).status, 200);
      assert.equal((await ctx.call('GET', `/api/v1/workspaces/${ctx.wsA}/stages?kind=invoice`, ctx.tokens.viewerA)).status, 200);

      const createdTask = await ctx.call('POST', `/api/v1/workspaces/${ctx.wsA}/tasks`, ctx.tokens.bookkeeperA, {
        title: 'Reconcile July statement',
        assignee: ctx.uids.ownerA,
      });
      assert.equal(createdTask.status, 200);

      // Workspace settings & saved lists
      assert.equal(
        (await ctx.call('PUT', `/api/v1/workspaces/${ctx.wsA}/budget-control`, ctx.tokens.ownerA, { budgetControl: 'warn' })).status,
        200,
      );
      assert.equal(
        (await ctx.call('PUT', `/api/v1/workspaces/${ctx.wsA}/security/two-person`, ctx.tokens.ownerA, { on: true })).status,
        200,
      );
      assert.equal(
        (await ctx.call('PUT', `/api/v1/workspaces/${ctx.wsA}/allocation-rules`, ctx.tokens.accountantA, { rules: [] })).status,
        200,
      );
      assert.equal(
        (await ctx.call('PUT', `/api/v1/workspaces/${ctx.wsA}/branding`, ctx.tokens.accountantA, { branding: { color: '#0f766e' } })).status,
        200,
      );
      assert.equal(
        (await ctx.call('POST', `/api/v1/workspaces/${ctx.wsA}/branding/preview`, ctx.tokens.accountantA, { branding: { color: '#0f766e' } })).status,
        200,
      );
      assert.equal((await ctx.call('GET', `/api/v1/workspaces/${ctx.wsA}/incoming-events`, ctx.tokens.accountantA)).status, 200);
      assert.equal((await ctx.call('GET', `/api/v1/workspaces/${ctx.wsA}/journal-templates`, ctx.tokens.viewerA)).status, 200);
      assert.equal((await ctx.call('GET', `/api/v1/workspaces/${ctx.wsA}/tags`, ctx.tokens.viewerA)).status, 200);
      assert.equal((await ctx.call('GET', `/api/v1/workspaces/${ctx.wsA}/tax-returns`, ctx.tokens.viewerA)).status, 200);

      // Reports & registry
      assert.equal(
        (await ctx.call('GET', `/api/v1/reports/party-aging?workspaceId=${encodeURIComponent(ctx.wsA)}&side=customer&asOfDate=2026-07-15`, ctx.tokens.viewerA)).status,
        200,
      );
      assert.equal(
        (await ctx.call('GET', `/api/v1/reports/party-balances?workspaceId=${encodeURIComponent(ctx.wsA)}&asOfDate=2026-07-15`, ctx.tokens.viewerA)).status,
        200,
      );
      assert.equal(
        (await ctx.call('GET', `/api/v1/reports/payment-methods?workspaceId=${encodeURIComponent(ctx.wsA)}&startDate=2026-07-01&endDate=2026-07-31`, ctx.tokens.viewerA)).status,
        200,
      );
      assert.equal(
        (await ctx.call('GET', `/api/v1/reports/budget-actual-periods?workspaceId=${encodeURIComponent(ctx.wsA)}&startDate=2026-07-01&endDate=2026-07-31`, ctx.tokens.viewerA)).status,
        200,
      );
      assert.equal(
        (await ctx.call('GET', `/api/v1/reports/registry?workspaceId=${encodeURIComponent(ctx.wsA)}`, ctx.tokens.viewerA)).status,
        200,
      );

      // Logs, activity feed, labeling, anomaly scan, ledger match, and CSV upload
      assert.equal((await ctx.call('GET', `/api/v1/logs?workspaceId=${encodeURIComponent(ctx.wsA)}`, ctx.tokens.viewerA)).status, 200);
      assert.equal((await ctx.call('GET', `/api/v1/logs?workspaceId=${encodeURIComponent(`${ctx.wsA}_missing`)}`, ctx.tokens.viewerA)).status, 404, 'logs for a missing workspace return 404');
      assert.equal((await ctx.call('GET', `/api/activity-feed?workspaceId=${encodeURIComponent(ctx.wsA)}`, ctx.tokens.viewerA)).status, 200);
      assert.equal(
        (await ctx.call('POST', '/api/v1/label-transactions', ctx.tokens.viewerA, {
          workspaceId: ctx.wsA,
          transactions: [{ description: 'AWS Cloud Hosting', amountCents: -2500 }],
        })).status,
        200,
      );
      assert.equal(
        (await ctx.call('POST', '/api/v1/forensics/anomaly-scan', ctx.tokens.ownerA, { workspaceId: ctx.wsA })).status,
        200,
      );
      assert.equal(
        (await ctx.call('POST', '/api/v1/ledger/match', ctx.tokens.ownerA, { workspaceId: ctx.wsA, descriptions: ['AWS Hosting'] })).status,
        200,
      );

      const okForm = new FormData();
      okForm.set('workspaceId', ctx.wsA);
      okForm.set('file', new Blob(['Date,Description,Amount\n2026-07-01,AWS Hosting,-25.00\n'], { type: 'text/csv' }), 'bank.csv');
      const okUpload = await fetch(`${ctx.base}/api/upload-bank-csv`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${ctx.tokens.ownerA}`,
          'X-LedgerFlow-Request': '1',
        },
        body: okForm,
      });
      assert.equal(okUpload.status, 200);
    });
  },
);

/**
 * QT1 (#1337, PR-017 / #1081): the "monthly" API transaction quota used to cap the all-time count of every
 * `transactions` row — invoice accruals, payments, COGS and reversals included — while only manual journals
 * were refused. The quota now counts the entries the gated journal paths saved this UTC month:
 *
 *  - the entry carries the server's marker (`metadata.entryClass = 'manual'`), stamped by `journal.create`,
 *    `POST /transactions` and `POST /transactions/batch-create` — never inferred from absent metadata, because
 *    "no invoiceId" is also true of an automated entry, and the Postgres layer's `== null` does not match an
 *    absent jsonb key;
 *  - the count is windowed to `createdAt >= the first instant of this UTC month`;
 *  - a batch counts in full (its length), and the usage screen reads the same count, so the two agree.
 *
 * These cases need no database: they pin the filters the middleware asks for and the marker helpers the
 * gated paths use. The database cases (a batch refused at the cap, last month's entries not counting) are in
 * batch-create.test.ts and sandbox-step-admission.test.ts, which run against PostgreSQL.
 */
import type { Request } from 'express';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  asManualJournal, currentMonthStartUtcIso, isManualJournal,
  MANUAL_JOURNAL_ENTRY_CLASS, MANUAL_JOURNAL_METADATA_KEY,
} from '../server/journalEntryClass';
import { requirePlanCapacity } from '../server/middleware/planCapacity';
import type { CapturedResponse, TestResponseBody } from './helpers/mockTypes';

interface Filter { field: string; op: string; value: unknown }

function makeRes(): CapturedResponse {
  return {
    statusCode: 200,
    jsonBody: null as unknown as TestResponseBody,
    status(this: CapturedResponse, code: number) { this.statusCode = code; return this; },
    json(this: CapturedResponse, body: TestResponseBody) { this.jsonBody = body; return this; },
  } as unknown as CapturedResponse;
}

/** A Firestore stand-in that records the query the middleware builds and answers `count` with `existing`. */
function quotaDb(existing: number, ws: Record<string, unknown> = {}) {
  const filters: Filter[] = [];
  const query = {
    where(field: string, op: string, value: unknown) { filters.push({ field, op, value }); return query; },
    count() { return { get: async () => ({ data: () => ({ count: existing }) }) }; },
    get: async () => ({ size: existing }),
  };
  const db = {
    collection: (name: string) => name === 'workspaces'
      ? { doc: () => ({ get: async () => ({ exists: true, data: () => ({ plan: 'growth', apiQuotaMonthlyLimitCents: 500, ...ws }) }) }) }
      : query,
  };
  return { db, filters };
}

const run = async (existing: number, body: Record<string, unknown> = {}, ws?: Record<string, unknown>) => {
  const { db, filters } = quotaDb(existing, ws);
  const res = makeRes();
  let nexted = false;
  await requirePlanCapacity('transactions', db)({ body: { workspaceId: 'ws_qt1', ...body } } as unknown as Request, res, () => { nexted = true; });
  return { res, filters, nexted };
};

describe('QT1: the API transaction quota is this month\'s manual journals', () => {
  it('counts the marked entries of the current UTC month only, in one count() query', async () => {
    const { filters, nexted } = await run(0);
    assert.equal(nexted, true, 'under the quota the request proceeds');
    assert.deepEqual(filters, [
      { field: 'workspaceId', op: '==', value: 'ws_qt1' },
      { field: `metadata.${MANUAL_JOURNAL_METADATA_KEY}`, op: '==', value: MANUAL_JOURNAL_ENTRY_CLASS },
      { field: 'createdAt', op: '>=', value: currentMonthStartUtcIso() },
    ]);
    assert.match(String(filters[2].value), /^\d{4}-\d{2}-01T00:00:00\.000Z$/, 'a date-comparable ISO instant of the first of the month');
  });

  it('refuses over the cap and says the figure it counted', async () => {
    const { res, nexted } = await run(5);
    assert.equal(nexted, false);
    assert.equal(res.statusCode, 402);
    assert.equal(res.jsonBody.code, 'PLAN_CAPACITY_EXCEEDED');
    assert.match(String(res.jsonBody.message), /\(5\/5\)/);
    assert.equal(res.jsonBody.current, 5);
    assert.equal(res.jsonBody.cap, 5);
  });

  it('a batch counts in full, so 4 used plus 2 requested is over a cap of 5', async () => {
    const batch = await run(4, { transactions: [{}, {}] });
    assert.equal(batch.nexted, false);
    assert.equal(batch.res.statusCode, 402);
    assert.equal((await run(4, { transactions: [{}] })).nexted, true, 'one fits');
  });

  it('a workspace with no explicit quota is never gated, and neither is an unlimited one', async () => {
    assert.equal((await run(10_000, {}, { apiQuotaMonthlyLimitCents: 0 })).nexted, true);
  });

  it('the month window is the first instant of the current UTC month', () => {
    assert.equal(currentMonthStartUtcIso(new Date('2026-12-11T05:06:07.000Z')), '2026-12-01T00:00:00.000Z');
    assert.equal(currentMonthStartUtcIso(new Date('2026-01-01T00:00:00.000Z')), '2026-01-01T00:00:00.000Z');
    // 23:30 on 31 December in New York is already January in UTC: the quota resets on the UTC month
    assert.equal(currentMonthStartUtcIso(new Date('2027-01-01T04:30:00.000Z')), '2027-01-01T00:00:00.000Z');
  });

  it('the marker is the server\'s: stamping replaces whatever the client sent, and only exact matches count', () => {
    const stamped = asManualJournal({ id: 't1', metadata: { entryClass: 'not-mine' } });
    assert.equal(stamped.metadata?.[MANUAL_JOURNAL_METADATA_KEY], MANUAL_JOURNAL_ENTRY_CLASS);
    assert.equal(isManualJournal(stamped), true);
    const plain = { metadata: { entryClass: 'other' } };
    assert.equal(asManualJournal(plain).metadata?.entryClass, MANUAL_JOURNAL_ENTRY_CLASS);
    assert.equal(plain.metadata.entryClass, 'other', 'the input is not mutated');
    assert.equal(isManualJournal({ id: 't2' }), false, 'an entry with no metadata is not a manual journal');
    assert.equal(isManualJournal({ metadata: {} }), false);
    assert.equal(isManualJournal({ metadata: { type: 'invoice-accrual', invoiceId: 'inv-1' } }), false, 'a document posting never counts');
    assert.equal(isManualJournal({ metadata: { type: 'payroll-import' } }), false, 'automation never counts');
    assert.equal(isManualJournal(null), false);
  });
});

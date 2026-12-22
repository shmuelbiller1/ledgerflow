/** Issue #1513: LB-24 (names), LB-30, LB-32, LB-33. */
import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';
import { MAX_VIOLATION_GROUPS, cspViolationSummary, recordCspViolation, resetCspViolations } from '../server/http/cspViolations';
import { sendError } from '../server/http/serverKit';
import { pruneRateLimitEntries } from '../server/middleware/sharedRateLimiter';

test('LB-30: a server fault’s thrown wording is not sent; a refusal’s details still are', () => {
  const sent: Array<Record<string, unknown>> = [];
  const res = { status() { return this; }, json(body: Record<string, unknown>) { sent.push(body); }, getHeader: () => undefined, locals: {} } as unknown as express.Response;
  sendError(res, 'Failed to fetch tax data', 500, 'connect ECONNREFUSED 10.0.0.5:5432');
  sendError(res, 'Invalid request', 400, 'amount is required');
  assert.equal(sent[0].details, undefined);
  assert.equal(sent[1].details, 'amount is required');
});

test('LB-32: one-off junk does not keep a later real violation out', () => {
  resetCspViolations();
  for (let i = 0; i < MAX_VIOLATION_GROUPS + 5; i++) recordCspViolation({ directive: 'img-src', blockedSource: `junk${i}`, documentPath: '/' });
  recordCspViolation({ directive: 'script-src', blockedSource: 'real', documentPath: '/' });
  const summary = cspViolationSummary();
  assert.equal(summary.groups.length, MAX_VIOLATION_GROUPS);
  assert.ok(summary.groups.some(g => g.blockedSource === 'real'));
  resetCspViolations();
});

const url = process.env.LF_TEST_DATABASE_URL;

test('LB-33: rate-limit counters are removed once their window is long past', { skip: !url && 'LF_TEST_DATABASE_URL not set' }, async () => {
  process.env.DATABASE_URL = url;
  const { getDb } = await import('../server/db/firestore');
  const db = getDb();
  const now = Date.parse('2026-12-22T00:00:00Z');
  const old = db.collection('rateLimitEntries').doc(`rl_old_${process.pid}`);
  const live = db.collection('rateLimitEntries').doc(`rl_live_${process.pid}`);
  await old.set({ keyHash: 'a', windowStart: now - 8 * 86_400_000, count: 1, workspaceId: '' });
  await live.set({ keyHash: 'b', windowStart: now - 3_600_000, count: 1, workspaceId: '' });
  assert.ok(await pruneRateLimitEntries(db, now) >= 1);
  assert.equal((await old.get()).exists, false);
  assert.equal((await live.get()).exists, true);
  await live.delete();
});

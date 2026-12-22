/** Issue #1513: LB-24 (names), LB-30, LB-32, LB-33. */
import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';
import { MAX_VIOLATION_GROUPS, cspViolationSummary, recordCspViolation, resetCspViolations } from '../server/http/cspViolations';
import { sendError } from '../server/http/serverKit';
import { pruneRateLimitEntries } from '../server/middleware/sharedRateLimiter';
import { MemoryDb } from './helpers/commandTestUtils';
import type { Firestore } from '../server/db/firestore';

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

test('LB-33: rate-limit counters are removed once their window is long past', async () => {
  const db = new MemoryDb();
  const now = Date.parse('2026-12-22T00:00:00Z');
  db.seed('rateLimitEntries/old', { windowStart: now - 8 * 86_400_000, count: 1 });
  db.seed('rateLimitEntries/live', { windowStart: now - 3_600_000, count: 1 });
  assert.equal(await pruneRateLimitEntries(db as unknown as Firestore, now), 1);
  assert.equal((await db.collection('rateLimitEntries').doc('live').get()).exists, true);
});

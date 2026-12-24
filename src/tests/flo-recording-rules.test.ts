/**
 * #1470 E18 (docs/PLAN.md §21): Flo's recording path uses the one shared decision from `recordingRules.ts`.
 * No database: the day rate is injected so every decision is exact.
 */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { Firestore } from '../server/db/firestore';
import type { StoredStep } from '../server/db/pg/sandboxReviewStore';
import type { RecordingLimit } from '../lib/scheduledWork';
import { floStepMayRecordAlone } from '../server/services/floRecording';
import { floRecordedTodayCents, floRecordingLimit } from '../lib/floRecording';

const HOME = 'USD';
const limit = (askAboveCents = 5000, askAbovePerDayCents?: number): RecordingLimit =>
  ({ enabled: true, byUid: 'owner', at: '2026-03-01T00:00:00.000Z', askAboveCents, currency: HOME,
    ...(askAbovePerDayCents ? { askAbovePerDayCents } : {}) });

const records = new Map<string, Record<string, unknown>>([
  ['vendors/v1', { workspaceId: 'ws_1' }],
  ['customers/c1', { workspaceId: 'ws_1' }],
]);
const db = {
  collection: (name: string) => ({
    doc: (id: string) => ({ get: async () => ({ data: () => records.get(`${name}/${id}`) }) }),
  }),
} as unknown as Firestore;

const step = (command: string, input: unknown, preview: Record<string, unknown> = {}): StoredStep => ({
  id: `s_${command}`, command, input,
  preview: { title: command, lines: [], effectiveDate: '2026-03-20', ...preview },
  state: 'pending',
} as unknown as StoredStep);

const ledger = [{ accountId: 'exp', amountCents: 1000 }, { accountId: 'cash', amountCents: -1000 }];
const workspace = (recordAlone?: RecordingLimit, groups?: string[]): Record<string, unknown> => ({
  currency: HOME,
  ...(recordAlone ? { floRecording: { recordAlone, ...(groups !== undefined ? { groups } : {}) } } : {}),
});
const evaluate = (row: StoredStep, ws: Record<string, unknown>, options: Parameters<typeof floStepMayRecordAlone>[5] = {}) =>
  floStepMayRecordAlone(db, 'ws_1', ws, row, [], options);
const bill = (cents: number, extra: Record<string, unknown> = {}) =>
  step('bill.create', { bill: { vendorId: 'v1', amountCents: cents, date: '2026-03-20', ...extra } });
const journal = (cents: number, extra: Record<string, unknown> = {}) =>
  step('journal.create', {
    transaction: {
      date: '2026-03-20', description: 'Paper', currency: HOME, ...extra,
      lines: [{ accountId: 'exp', amountCents: cents }, { accountId: 'cash', amountCents: -cents }],
    },
  }, { accounts: ledger });

describe('#1470 E18 Flo recording decisions', () => {
  test('Flo is off at the start and has no built-in amount', async () => {
    assert.equal(floRecordingLimit(workspace(), HOME), null);
    assert.equal(floRecordingLimit({ currency: HOME, floRecording: { recordAlone: { enabled: true, byUid: 'owner', at: 'now' } } }, HOME), null);
    assert.equal(floRecordingLimit(workspace({ ...limit(), currency: 'EUR' }), HOME), null);
    const answer = await evaluate(journal(1000), workspace());
    assert.equal(answer.ok, false);
    assert.match(answer.reason ?? '', /off/);
  });

  test('a command not on the allowlist waits for a person', async () => {
    const ws = workspace(limit());
    const answer = await evaluate(step('payment.creditrefund', { customerId: 'c1', amountCents: 100 }), ws);
    assert.equal(answer.ok, false);
    assert.match(answer.reason ?? '', /no group|always waits/);
  });

  test('no-amount work is allowed without an amount, and amount work inside the limit is allowed', async () => {
    const ws = workspace(limit());
    assert.equal((await evaluate(step('tasks.create', { task: { title: 'Call the vendor' } }), ws)).ok, true);
    const atLimit = await evaluate(bill(5000), ws);
    assert.equal(atLimit.ok, true);
    assert.equal(atLimit.convertedCents, 5000);
    const above = await evaluate(bill(5001), ws);
    assert.equal(above.ok, false);
    assert.match(above.reason ?? '', /Above the owner/);
    const noAmount = await evaluate(step('bill.create', { bill: { vendorId: 'v1', date: '2026-03-20' } }), ws);
    assert.equal(noAmount.ok, false);
    assert.match(noAmount.reason ?? '', /No amount was found/);
  });

  test('a missing or wrong exchange rate waits; a good rate converts with the higher rate', async () => {
    const ws = workspace(limit());
    const foreign = (extra: Record<string, unknown>) => journal(1000, { currency: 'EUR', ...extra });
    const missingInput = await evaluate(foreign({ exchangeRate: undefined }), ws, { dayRate: async () => 1 });
    assert.equal(missingInput.ok, false);
    assert.match(missingInput.reason ?? '', /without an exchange rate/);
    const missingDay = await evaluate(foreign({ exchangeRate: 1.03 }), ws, { dayRate: async () => undefined });
    assert.equal(missingDay.ok, false);
    assert.match(missingDay.reason ?? '', /No exchange rate to compare/);
    const wrong = await evaluate(foreign({ exchangeRate: 1.1 }), ws, { dayRate: async () => 1 });
    assert.equal(wrong.ok, false);
    assert.match(wrong.reason ?? '', /more than 5 percent/);
    const good = await evaluate(foreign({ exchangeRate: 1.03 }), ws, { dayRate: async () => 1 });
    assert.deepEqual(good, { ok: true, convertedCents: 1030 });
    const higherDay = await evaluate(foreign({ exchangeRate: 1.03 }), ws, { dayRate: async () => 1.04 });
    assert.deepEqual(higherDay, { ok: true, convertedCents: 1040 });
  });

  test('a name with no group waits, and a group switched off waits; an empty list allows nothing', async () => {
    assert.equal((await evaluate(journal(1000), workspace(limit()), {})).ok, true);
    const salesOnly = workspace(limit(), ['sales']);
    const billOff = await evaluate(bill(1000), salesOnly);
    assert.equal(billOff.ok, false);
    assert.match(billOff.reason ?? '', /group of work waits/);
    const invoiceOn = await evaluate(step('invoice.create', { invoice: { customerId: 'c1', amountCents: 1000, date: '2026-03-20' } }), salesOnly);
    assert.equal(invoiceOn.ok, true);
    const none = await evaluate(journal(1000), workspace(limit(), []));
    assert.equal(none.ok, false);
    assert.match(none.reason ?? '', /group of work waits/);
  });

  test('a new customer or vendor and a paid bill wait; corrections wait until the own-work check is built', async () => {
    const ws = workspace(limit());
    const newVendor = await evaluate(bill(1000, { vendorId: 'missing' }), ws);
    assert.equal(newVendor.ok, false);
    assert.match(newVendor.reason ?? '', /new customer or vendor/);
    const paid = await evaluate(bill(1000, { amountPaidCents: 100 }), ws);
    assert.equal(paid.ok, false);
    assert.match(paid.reason ?? '', /already paid/);
    const correction = await evaluate(step('bill.update', { billId: 'b1', amountCents: 100 }), ws);
    assert.equal(correction.ok, false);
    assert.match(correction.reason ?? '', /own-work check/);
  });

  test('the optional day total is read per day from the same Flo switch', () => {
    const now = Date.parse('2026-03-20T12:00:00.000Z');
    const ws = { currency: HOME, floRecording: { recordAlone: limit(5000, 12000), daily: { day: '2026-03-20', acceptedCents: 4000 } } };
    assert.equal(floRecordedTodayCents(ws, now), 4000);
    assert.equal(floRecordedTodayCents(ws, now + 86_400_000), 0);
    assert.equal(floRecordingLimit(ws, HOME)?.askAbovePerDayCents, 12000);
  });
});

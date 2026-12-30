import test from 'node:test';
import assert from 'node:assert/strict';
import { bankLineAgeGroup, bankLineWaitingDate, oldestBankLinesFirst } from '../areas/banking/domain/bankLineAge';

/** the tests pass the zone explicitly so a dev machine's clock zone cannot move a day across a boundary */
const TZ = 'UTC';

test('B-3: exact calendar boundaries, future and invalid dates (statement-date fallback)', () => {
  const cases = [
    ['2026-11-20', 'under7'], ['2026-11-14', 'under7'],
    ['2026-11-13', '7to30'], ['2026-10-21', '7to30'],
    ['2026-10-20', 'over30'], ['2026-11-21', 'future'],
    ['', 'unknown'], ['2026-02-30', 'unknown'],
  ];
  for (const [date, expected] of cases) assert.equal(bankLineAgeGroup({ date }, '2026-11-20', TZ), expected, date);
  assert.equal(bankLineAgeGroup({ date: '2024-02-29' }, '2024-03-07', TZ), '7to30');
  assert.equal(bankLineAgeGroup({ date: '2026-03-07' }, '2026-03-14', TZ), '7to30', 'DST is not a fractional day');
  assert.equal(bankLineAgeGroup({ date: '2026-11-20' }, 'invalid', TZ), 'unknown');
});

test('B-3: the waiting date is the arrival day when the line has one, the statement date when it does not, and never invented', () => {
  assert.equal(bankLineWaitingDate({ date: '2026-08-01', createdAt: '2026-11-19T10:00:00.000Z' }, TZ), '2026-11-19', 'arrival governs');
  assert.equal(bankLineWaitingDate({ date: '2026-08-01' }, TZ), '2026-08-01', 'older records without provenance keep their statement date');
  assert.equal(bankLineWaitingDate({ date: '2026-08-01', createdAt: '' }, TZ), '2026-08-01');
  assert.equal(bankLineWaitingDate({ date: '2026-08-01', createdAt: 'not-a-date' }, TZ), '2026-08-01', 'an unusable arrival falls back, never replaces the evidence');
  assert.equal(bankLineWaitingDate({ date: 'also-bad', createdAt: 'also-bad' }, TZ), 'also-bad');
});

test('B-3: waiting age follows arrival, not the statement date', () => {
  // a statement dated months ago, imported yesterday: waited a day, not months
  assert.equal(bankLineAgeGroup({ date: '2026-08-01', createdAt: '2026-11-19T10:00:00.000Z' }, '2026-11-20', TZ), 'under7');
  // a line that arrived 40 days ago waits 40 days even though its statement date is recent
  assert.equal(bankLineAgeGroup({ date: '2026-11-15', createdAt: '2026-10-11T10:00:00.000Z' }, '2026-11-20', TZ), 'over30');
  // no provenance: the statement date still governs (the records imported before it was recorded)
  assert.equal(bankLineAgeGroup({ date: '2026-10-20' }, '2026-11-20', TZ), 'over30');
  // an arrival in the same zone as `today` never reads as future, even with a future statement date
  assert.equal(bankLineAgeGroup({ date: '2026-12-30', createdAt: '2026-11-20T23:30:00.000Z' }, '2026-11-20', TZ), 'under7');
  // neither piece of evidence usable: unknown, never a guess
  assert.equal(bankLineAgeGroup({ date: 'bad', createdAt: 'also-bad' }, '2026-11-20', TZ), 'unknown');
});

test('B-3: oldest waiting first by the same date the groups use, stable equal dates, unknown last, cache untouched', () => {
  const lines = [
    { id: 'bad', date: 'bad' },
    { id: 'fresh-arrival', date: '2020-06-01', createdAt: '2026-11-19T09:00:00.000Z' },
    { id: 'recent', date: '2026-11-20' },
    { id: 'old1', date: '2026-10-01' },
    { id: 'old2', date: '2026-10-01' },
    { id: 'future', date: '2026-12-01' },
  ];
  const original = structuredClone(lines);
  // waiting dates: old1/old2 = 2026-10-01, fresh-arrival = 2026-11-19 (its arrival, not 2020),
  // recent = 2026-11-20, future = 2026-12-01, bad = never
  assert.deepEqual(oldestBankLinesFirst(lines, TZ).map(l => l.id), ['old1', 'old2', 'fresh-arrival', 'recent', 'future', 'bad']);
  assert.deepEqual(lines, original);
  assert.deepEqual(oldestBankLinesFirst([], TZ), []);
});

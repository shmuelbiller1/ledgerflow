/**
 * P-2: the approvals inbox rows — which bills wait for a decision, in which order, and the shared
 * "may decide" test the bill page and the inbox use. Amounts are worked out by hand against the default
 * limit of 500000 minor units (DEFAULT_BILL_LIMIT_CENTS), in the book's own currency.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { billApprovalInbox, billHeldForApproval, mayDecideHeldBills } from '../lib/billApproval';

const awaiting = (requestedBy: string, requestedAt: string) => ({ approval: { state: 'awaiting', thresholdCents: 500000, requestedBy, requestedAt } });

test('P-2: JPY books — a USD bill is measured in yen at its own rate; oldest request first', () => {
  // $4,000.00 (400000 cents) at 150 yen per dollar = ¥600,000 → over ¥500,000, held
  // $3,000.00 (300000 cents) at 150 = ¥450,000 → under, not held
  // ¥500,000 exactly → not held (over means strictly more); ¥500,001 → held
  const bills = [
    { id: 'usd-big', number: 'B-3', vendorName: 'Acme Inc', status: 'pending', currency: 'USD', exchangeRate: 150, amountCents: 400000, metadata: awaiting('u-sam', '2026-12-03T10:00:00Z') },
    { id: 'usd-small', number: 'B-4', vendorName: 'Acme Inc', status: 'pending', currency: 'USD', exchangeRate: 150, amountCents: 300000, metadata: awaiting('u-sam', '2026-12-01T10:00:00Z') },
    { id: 'jpy-limit', number: 'B-5', vendorName: '東京商事', status: 'pending', currency: 'JPY', amountCents: 500000 },
    { id: 'jpy-over', number: 'B-6', vendorName: '東京商事', status: 'pending', currency: 'JPY', amountCents: 500001, metadata: awaiting('u-dana', '2026-11-28T08:00:00Z') },
  ];
  assert.equal(billHeldForApproval(bills[0], 'JPY', undefined), true);
  assert.equal(billHeldForApproval(bills[1], 'JPY', undefined), false);
  assert.equal(billHeldForApproval(bills[2], 'JPY', undefined), false);
  const rows = billApprovalInbox(bills, 'JPY', undefined);
  assert.deepEqual(rows.map(r => r.id), ['jpy-over', 'usd-big'], 'oldest request (28 Nov) before the newer one (3 Dec)');
  assert.deepEqual(rows[1], { id: 'usd-big', number: 'B-3', vendorName: 'Acme Inc', amountCents: 400000, currency: 'USD',
    requestedBy: 'u-sam', requestedAt: '2026-12-03T10:00:00Z' }, 'the amount stays in the bill\'s own currency for display');
});

test('P-2: KWD books (three decimals) with a workspace limit; decided records, drafts and paid bills stay out', () => {
  // limit KWD 1,000.000 = 1000000 fils; KWD 1,250.500 = 1250500 fils → held; KWD 999.999 → not
  const limit = { billThresholdCents: 1000000 };
  const bills = [
    { id: 'held', number: 'K-1', status: 'pending', currency: 'KWD', amountCents: 1250500, date: '2026-11-20' },
    { id: 'under', number: 'K-2', status: 'pending', currency: 'KWD', amountCents: 999999, date: '2026-11-01' },
    { id: 'decided', number: 'K-3', status: 'pending', currency: 'KWD', amountCents: 2000000, metadata: { approval: { state: 'approved', thresholdCents: 1000000 } } },
    { id: 'draft', number: 'K-4', status: 'draft', currency: 'KWD', amountCents: 2000000 },
    { id: 'paid', number: 'K-5', status: 'paid', currency: 'KWD', amountCents: 2000000 },
    { id: 'old', number: 'K-6', status: 'pending', currency: 'KWD', amountCents: 1000001, date: '2026-10-05' },
  ];
  const rows = billApprovalInbox(bills, 'KWD', limit);
  assert.deepEqual(rows.map(r => r.id), ['old', 'held'], 'a bill held before the server kept records sorts by its own date');
  assert.equal(rows[0].requestedBy, undefined);
  assert.deepEqual(billApprovalInbox(bills, 'KWD', { billThresholdCents: 5000000 }), [], 'a higher limit holds nothing');
});

test('P-2: who may decide — owner, accountant, active delegate; not a bookkeeper or an expired delegate', () => {
  const ws = { uid: 'owner-1', roles: { acc: 'accountant', bk: 'bookkeeper', view: 'viewer' } };
  const noon = (day: string) => `${day}T12:00:00Z`;
  assert.equal(mayDecideHeldBills(ws, 'owner-1', noon('2026-12-06')), true);
  assert.equal(mayDecideHeldBills(ws, 'acc', noon('2026-12-06')), true);
  assert.equal(mayDecideHeldBills(ws, 'bk', noon('2026-12-06')), false);
  assert.equal(mayDecideHeldBills(ws, 'view', noon('2026-12-06')), false);
  const delegated = { ...ws, approvalDelegates: [{ from: 'owner-1', to: 'bk', until: '2026-12-06' }] };
  assert.equal(mayDecideHeldBills(delegated, 'bk', noon('2026-12-06')), true, 'the last day is included');
  assert.equal(mayDecideHeldBills(delegated, 'bk', noon('2026-12-07')), false, 'and the day after it is over');
  assert.equal(mayDecideHeldBills(ws, undefined, noon('2026-12-06')), true, 'nobody signed in: left to the server');
});

test('P-2: a delegation ends on the workspace\'s own day (its time zone, as the server checks), not the browser\'s', () => {
  const until = '2026-12-06';
  const israel = { uid: 'owner-1', roles: { bk: 'bookkeeper' }, timezone: 'Asia/Jerusalem', approvalDelegates: [{ from: 'owner-1', to: 'bk', until }] };
  // 21:30 UTC on 6 Dec = 23:30 on 6 Dec in Jerusalem (UTC+2 in December): still the last day
  assert.equal(mayDecideHeldBills(israel, 'bk', '2026-12-06T21:30:00Z'), true);
  // 22:30 UTC on 6 Dec = 00:30 on 7 Dec in Jerusalem: over — although a New York browser still reads 6 Dec (17:30)
  assert.equal(mayDecideHeldBills(israel, 'bk', '2026-12-06T22:30:00Z'), false);
  // Los Angeles books (UTC−8): 05:00 UTC on 7 Dec is 21:00 on 6 Dec there — still the last day,
  // although the UTC date (and a browser in Tel Aviv) already reads 7 Dec
  const la = { ...israel, timezone: 'America/Los_Angeles' };
  assert.equal(mayDecideHeldBills(la, 'bk', '2026-12-07T05:00:00Z'), true);
  assert.equal(mayDecideHeldBills(la, 'bk', '2026-12-07T08:30:00Z'), false, '00:30 on 7 Dec in Los Angeles');
  // no time zone saved: the server's default, UTC
  const utc = { ...israel, timezone: undefined };
  assert.equal(mayDecideHeldBills(utc, 'bk', '2026-12-06T23:59:00Z'), true);
  assert.equal(mayDecideHeldBills(utc, 'bk', '2026-12-07T00:00:00Z'), false);
});

/** Section F H08: the first scheduled workflow is read-only, opt-in and never pays or emails. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { isUtilityBill, planUtilityBillsWorkflow, runDailyUtilityBillsWorkflow, type UtilityBillLike } from '../server/services/utilityBillsWorkflow';
import { BACKGROUND_JOBS } from '../server/jobs/jobRegistry';
import { DAILY_JOBS } from '../lib/jobSchedule';

const bills: UtilityBillLike[] = [
  { id: 'b1', vendorName: 'City Electric', dueDate: '2026-12-24', amountCents: 12000, currency: 'USD', status: 'draft' },
  { id: 'b2', vendorName: 'Water Works', category: 'Utilities', dueDate: '2026-12-10', amountCents: 5000, currency: 'USD', status: 'open' },
  { id: 'b3', vendorName: 'City Electric', dueDate: '2026-12-30', amountCents: 8000, currency: 'USD', status: 'draft' },
  { id: 'b4', vendorName: 'Paper Supply', category: 'Office', dueDate: '2026-12-23', amountCents: 3000, currency: 'USD', status: 'draft' },
  { id: 'b5', vendorName: 'Gas & Heat', dueDate: '2026-12-20', amountCents: 9000, currency: 'USD', status: 'paid' },
  { id: 'b6', vendorName: 'Phone Co', dueDate: '2026-12-22', amountCents: 4500, currency: 'USD', status: 'draft' },
];

test('Section F: utility bill workflow is listed in the daily schedule exactly once', () => {
  assert.equal(BACKGROUND_JOBS.filter(job => job.id === 'utilityBills').length, 1);
  assert.equal(DAILY_JOBS.filter(job => job.id === 'utilityBills').length, 1);
  const index = (id: string) => BACKGROUND_JOBS.findIndex(job => job.id === id);
  assert.equal(DAILY_JOBS.findIndex(job => job.id === 'utilityBills'), index('utilityBills'));
});

test('Section F: utility bill planning lists due and overdue utility bills, not payments or reminders', () => {
  assert.equal(isUtilityBill(bills[0]), true);
  assert.equal(isUtilityBill(bills[3]), false);
  const plan = planUtilityBillsWorkflow({ workspaceId: 'ws1', enabled: true, bills, today: '2026-12-22', windowDays: 7 });
  assert.equal(plan.sideEffects, 'none');
  assert.deepEqual(plan.proposals.map(p => p.billId), ['b2', 'b6', 'b1'], 'overdue and due-soon bills, ordered by date');
  assert.equal(plan.proposals[0].overdue, true);
  assert.equal(plan.proposals[1].daysUntilDue, 0);
  assert.ok(plan.proposals.every(p => p.action === 'review-utility-bill' && p.externalEffect === 'none'));
  assert.equal(plan.proposals.some(p => p.billId === 'b3'), false, 'outside the 7-day window');
  assert.equal(plan.proposals.some(p => p.billId === 'b4'), false, 'not a utility bill');
  assert.equal(plan.proposals.some(p => p.billId === 'b5'), false, 'paid bills need no review');
  assert.match(plan.note, /Nothing was posted, paid, filed or emailed/);
});

test('Section F: an opted-out workspace gets no proposals, and the runner only reads opted-in workspaces', async () => {
  const off = planUtilityBillsWorkflow({ workspaceId: 'ws1', enabled: false, bills, today: '2026-12-22' });
  assert.equal(off.proposals.length, 0);
  assert.equal(off.sideEffects, 'none');

  const store = new Map<string, Array<Record<string, unknown>>>([
    ['workspaces', [{ id: 'ws_on', scheduledWorkflows: { utilityBills: { enabled: true } } }, { id: 'ws_off' }]],
    ['bills', [{ id: 'b1', workspaceId: 'ws_on', vendorName: 'City Electric', dueDate: '2026-12-24', amountCents: 12000, currency: 'USD', status: 'draft' },
      { id: 'b2', workspaceId: 'ws_off', vendorName: 'City Electric', dueDate: '2026-12-24', amountCents: 12000, currency: 'USD', status: 'draft' }]],
  ]);
  let billReads = 0;
  const fakeDb = {
    collection(name: string) {
      const rows = store.get(name) || [];
      return {
        async get() {
          if (name === 'bills') billReads++;
          return { docs: rows.map(row => ({ id: row.id, data: () => row })) };
        },
        where(field: string, _op: string, value: unknown) {
          const filtered = rows.filter(row => row[field] === value);
          return { async get() { if (name === 'bills') billReads++; return { docs: filtered.map(row => ({ id: row.id, data: () => row })) }; } };
        },
      };
    },
  };
  const result = await runDailyUtilityBillsWorkflow(fakeDb as never, { today: '2026-12-22' });
  assert.deepEqual(result, { workspaces: 1, proposals: 1, skipped: 0 });
  assert.equal(billReads, 1, 'opted-out workspace bills are not read');
});

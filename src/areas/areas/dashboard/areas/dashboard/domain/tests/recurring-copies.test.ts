/**
 * What a repeating invoice or bill hands on to its copies: nothing that happened to the first one. And one invoice has one
 * schedule, however often it is saved.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, test } from 'node:test';
import { HAPPENED_TO_THE_ORIGINAL, freshCopy } from '../lib/freshCopy';
import { recurringBillSchedule } from '../lib/recurringBills';
import { recurringInvoiceSchedule, scheduleAfterSave, type InvoiceSchedule } from '../lib/recurringInvoices';
import type { Bill, Invoice } from '../types';

const invoice = {
  id: 'i1', uid: 'u1', workspaceId: 'w1', number: 'INV-7', customerId: 'c1', customerName: 'Acme', date: '2026-01-31', dueDate: '2026-02-14', status: 'paid', type: 'recurring',
  currency: 'EUR', exchangeRate: 1.08, amountCents: 12_000, taxAmountCents: 2_000, items: [{ id: 'l1', description: 'Support', quantity: 1, rateCents: 10_000, amountCents: 10_000, accountId: 'rev' }],
  amountPaidCents: 12_000, settledByRecordsCents: 12_000, depositCents: 500, paidAt: '2026-02-01', revenueSchedule: { id: 's1' }, approval: { state: 'approved', decidedBy: 'u2' },
  paymentToken: 'secret', viewedAt: '2026-02-01', viewCount: 3, isLocked: true, metadata: { note: 'x' },
} as unknown as Invoice;

describe('a copy of an invoice or bill', () => {
  test('keeps what it is for and leaves what happened to it', () => {
    assert.deepEqual(freshCopy(invoice), { customerId: 'c1', customerName: 'Acme', type: 'recurring', currency: 'EUR', amountCents: 12_000, taxAmountCents: 2_000, items: invoice.items });
  });

  test('does not bill the hours of the original again: a line made from time keeps its words and price only', () => {
    const line = { id: 'l1', description: 'Design (1:30 h)', quantity: 1.5, rateCents: 9_000, amountCents: 13_500, metadata: { timeEntryId: 't1', minutes: 90, colour: 'blue' } };
    const original = { ...invoice, items: [line] } as unknown as Invoice;
    assert.deepEqual(freshCopy(original).items, [{ ...line, metadata: { colour: 'blue' } }]);
    assert.equal(line.metadata.timeEntryId, 't1', 'the original keeps them');
  });

  test('every field of an invoice and a bill is on one side or the other: a new field has to choose', () => {
    const copied = {
      Invoice: ['customerId', 'customerName', 'amountCents', 'taxAmountCents', 'taxRate', 'taxCents', 'salesTaxCents', 'tags', 'type', 'recurringInterval', 'paymentTerms', 'items', 'progressPercentage', 'discountCents',
        'retainageCents', 'taxInclusive', 'taxVersion', 'lineSumCents', 'taxCodeId', 'taxTreatment', 'taxBreakdown', 'pricesIncludeTax', 'currency', 'milestone'],
      Bill: ['vendorId', 'vendorName', 'amountCents', 'currency', 'taxAmountCents', 'taxRate', 'taxCents', 'salesTaxCents', 'tags', 'splits', 'projectId', 'taxInclusive', 'taxVersion', 'lineSumCents', 'taxCodeId',
        'taxTreatment', 'taxBreakdown', 'pricesIncludeTax', 'selfAssessedTaxCents'],
    };
    const source = readFileSync(new URL('../model/documents.ts', import.meta.url), 'utf8');
    for (const [name, kept] of Object.entries(copied)) {
      const body = source.split(`export interface ${name} {`)[1].split('\n}')[0];
      const fields = [...new Set([...body.matchAll(/^ {2}([a-zA-Z]+)\??:/gm)].map(m => m[1]))];
      assert.ok(fields.length > 30, name);
      assert.deepEqual(fields.filter(f => kept.includes(f) === (HAPPENED_TO_THE_ORIGINAL as readonly string[]).includes(f)), [], `${name}: say in lib/freshCopy.ts whether a copy leaves it, or here that it is copied`);
    }
  });

  test('a schedule of a paid, spread and approved invoice carries none of that; its rate only values the schedule', () => {
    const schedule = recurringInvoiceSchedule(invoice);
    assert.deepEqual(schedule.invoiceTemplate, { customerId: 'c1', customerName: 'Acme', currency: 'EUR', exchangeRate: 1.08, amountCents: 12_000, taxAmountCents: 2_000, items: invoice.items, dueDays: 14 });
    assert.deepEqual([schedule.nextOccurrence, schedule.anchorDay, schedule.sourceInvoiceId], ['2026-02-28', 31, 'i1']);
    const bill = { ...invoice, customerId: undefined, vendorId: 'v1', splits: [], prepaidSchedule: { id: 's2' }, receiptUrl: 'x' } as unknown as Bill;
    const { billTemplate } = recurringBillSchedule(bill, 'monthly');
    assert.deepEqual(['prepaidSchedule', 'settledByRecordsCents', 'receiptUrl', 'metadata', 'viewCount'].filter(f => f in billTemplate), []);
  });
});

describe('saving an invoice that repeats', () => {
  const kept = { ...recurringInvoiceSchedule(invoice), id: 'r1' } as unknown as InvoiceSchedule;
  const older = { ...kept, id: 'r0', sourceInvoiceId: undefined } as InvoiceSchedule;

  test('starts one schedule, the first time', () => {
    assert.ok('create' in scheduleAfterSave(invoice, undefined, [])!, 'a new invoice');
    assert.ok('create' in scheduleAfterSave(invoice, { ...invoice, type: 'standard' }, [])!, 'an invoice that is now set to repeat');
    assert.equal(scheduleAfterSave({ ...invoice, type: 'standard' }, undefined, []), null, 'an ordinary one');
  });

  test('saved again, it keeps the one it has', () => {
    assert.equal(scheduleAfterSave({ ...invoice, amountCents: 13_000 }, invoice, [kept]), null, 'a corrected line');
    assert.equal(scheduleAfterSave(invoice, invoice, []), null, 'its schedule was deleted on purpose');
    assert.equal(scheduleAfterSave(invoice, { ...invoice, type: 'standard' }, [kept]), null, 'taken off and put back');
    assert.equal(scheduleAfterSave(invoice, invoice, [older]), null, 'a schedule from before it named its invoice');
  });

  test('another interval goes to its own schedule', () => {
    const yearly = { ...invoice, recurringInterval: 'yearly' } as Invoice;
    assert.deepEqual(scheduleAfterSave(yearly, invoice, [{ ...kept, id: 'other', sourceInvoiceId: 'i9' }, kept]), { id: 'r1', frequency: 'yearly' });
    assert.deepEqual(scheduleAfterSave(yearly, invoice, [older]), { id: 'r0', frequency: 'yearly' });
  });
});

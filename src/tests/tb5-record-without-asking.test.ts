import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { paymentCreditApplyCommand } from '../server/commands/payments';
import { labelAxisIdForWorkspace, plainDraftTitle } from '../server/commands/sandboxStepCommands';
import { vendorsOfSteps } from '../server/services/agentPrepare';

const collectionDb = (rows: Record<string, Record<string, unknown>>) => ({
  collection: (name: string) => ({
    doc: (id: string) => ({
      get: async () => { const row = rows[`${name}/${id}`]; return { data: () => row }; },
    }),
  }),
  pool: { query: async () => ({ rows: [] }) },
});

describe('TB-5 record without asking stays without widening', () => {
  test('waiting payment titles use the amount and party without claiming posting', () => {
    for (const [currency, amountCents, expected] of [['JPY', 1250, '¥1,250'], ['KWD', 12500, '12.500'], ['USD', 12500, '$125.00']] as const) {
      const title = plainDraftTitle('payment.receive', {}, { payment: { currency, amountCents, direction: 'received', entityName: 'Acme' } },
        { description: 'Payment PAY-1 recorded for Acme.' } as never, undefined, undefined);
      assert.doesNotMatch(title, /recorded|PAY-1/i);
      assert.ok(title.includes(expected), title);
      assert.match(title, /Acme/);
    }
  });

  test('payment.creditapply preview names the credit note and the invoice', async () => {
    const rows = {
      'creditNotes/cn1': { workspaceId: 'ws', number: 'CN-7', customerName: 'Acme', currency: 'USD' },
      'invoices/inv1': { workspaceId: 'ws', number: 'INV-12', customerName: 'Acme', currency: 'USD' },
    };
    const ctx = { db: collectionDb(rows), workspaceId: 'ws', workspace: { currency: 'USD', timezone: 'UTC' } };
    const preview = await paymentCreditApplyCommand.preview!(ctx as never, {
      kind: 'customer', creditId: 'cn1', documentId: 'inv1', amountCents: 9950, date: '2026-12-30',
    });
    assert.match(preview.title, /CN-7/);
    assert.match(preview.title, /INV-12/);
    assert.doesNotMatch(preview.title, /cn1|inv1/);
    assert.match(preview.lines.join(' '), /INV-12/);
    assert.doesNotMatch(preview.lines.join(' '), /inv1/);
  });

  test('tryOut helpers refuse a vendorId that does not exist and accept one in the books', async () => {
    const db = collectionDb({ 'vendors/v1': { workspaceId: 'ws', name: 'Paper Co' } });
    const context = { workspaceId: 'ws', personId: 'p1', operations: [] };
    const steps = [{ action: 'vendorcredit.create', input: { vendorCredit: { vendorId: 'missing' } } }];
    await assert.rejects(vendorsOfSteps(db as never, context as never, steps), (error: { code?: string }) => error.code === 'VENDOR_NOT_FOUND');
    await vendorsOfSteps(db as never, context as never, [{ action: 'vendorcredit.create', input: { vendorCredit: { vendorId: 'v1' } } }]);
  });

  test('label axes that capabilities lists accept new values, including the default axes', () => {
    assert.equal(labelAxisIdForWorkspace({}, 'project'), 'project');
    assert.equal(labelAxisIdForWorkspace({}, 'Project'), 'project');
    assert.equal(labelAxisIdForWorkspace({}, 'category'), undefined);
    assert.equal(labelAxisIdForWorkspace({ dimensions: [{ id: 'vehicle', name: 'Vehicle' }] }, 'vehicle'), 'vehicle');
    assert.equal(labelAxisIdForWorkspace({ dimensions: [{ id: 'vehicle', name: 'Vehicle' }] }, 'project'), undefined);
  });
});

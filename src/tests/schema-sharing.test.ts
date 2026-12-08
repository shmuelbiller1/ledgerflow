import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildSync } from 'esbuild';
import { z as originalZod } from 'zod';
import { z } from '../lib/validation';
import { BillSchema, CreditNoteSchema, InvoiceSchema, TransactionLineSchema, VendorCreditSchema } from '../schemas';

test('shared field validators retain requiredness, defaults and differing document money bounds', () => {
  // Sharing the namespace must use the original constructors, not an adapter or a second validator.
  assert.equal(z.ZodType, originalZod.ZodType);
  assert.equal(z.string, originalZod.string);
  assert.equal(z.number, originalZod.number);
  assert.equal(z.enum, originalZod.enum);
  assert.equal(z.toJSONSchema, originalZod.toJSONSchema);
  for (const currency of ['JPY', 'KWD']) {
    const invoice = { workspaceId: 'books', status: 'draft', currency };
    assert.equal(InvoiceSchema.safeParse(invoice).success, true);
    const bill = { workspaceId: 'books', vendorId: 'vendor', dueDate: '2026-12-04', status: 'draft', currency };
    assert.equal(BillSchema.safeParse(bill).success, false);
    assert.equal(BillSchema.safeParse({ ...bill, amountCents: 0 }).success, true);
    for (const amountCents of [-1, 1.5, Number.NaN, Infinity]) {
      assert.equal(InvoiceSchema.safeParse({ ...invoice, amountCents }).success, false);
      assert.equal(BillSchema.safeParse({ ...bill, amountCents }).success, false);
    }
    for (const amountCents of [1, 1000]) {
      assert.equal(InvoiceSchema.safeParse({ ...invoice, amountCents }).success, true);
      assert.equal(BillSchema.safeParse({ ...bill, amountCents }).success, true);
    }
  }
  for (const [schema, party] of [[CreditNoteSchema, { customerId: 'customer' }], [VendorCreditSchema, { vendorId: 'vendor' }]] as const) {
    const credit = { workspaceId: 'books', ...party, date: '2026-12-04', amountCents: 1 };
    const parsed = schema.parse(credit);
    assert.equal(parsed.status, 'open');
    assert.equal(parsed.currency, 'USD');
    assert.equal(schema.safeParse({ ...credit, amountCents: 0 }).success, false);
  }
  // Sharing optional integer validators must not turn signed journal lines nonnegative.
  assert.equal(TransactionLineSchema.parse({ accountId: 'cash', amountCents: -1000 }).amountCents, -1000);
});

test('importing one schema excludes unused schema construction from bundles', () => {
  const result = buildSync({
    stdin: { contents: "export { TransactionLineSchema } from './src/schemas';", resolveDir: process.cwd(), loader: 'ts' },
    bundle: true, platform: 'node', format: 'cjs', packages: 'external', write: false,
  });
  const source = result.outputFiles[0].text;
  assert.match(source, /TransactionLineSchema/);
  for (const unused of ['ReceiptPayloadSchema', 'PaymentSchema', 'EstimateSchema', 'InvoiceSchema', 'VendorCreditSchema']) {
    assert.doesNotMatch(source, new RegExp(`\\b${unused}\\b`));
  }
});

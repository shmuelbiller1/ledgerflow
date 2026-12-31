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
    // no currency given: the books' own, which only the server knows. It was stored as dollars, in yen books too
    assert.equal(parsed.currency, undefined);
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

test('shared command primitives preserve exact schemas, parsing, bounds and refinement errors', async () => {
  const shared = await import('../lib/validation');
  const originals = {
    nonempty: z.string().min(1),
    id200: z.string().min(1).max(200),
    optionalText: z.string().optional(),
    optionalAny: z.unknown().optional(),
    optionalBool: z.boolean().optional(),
    optionalNonempty: z.string().min(1).optional(),
    trimmedText: z.string().trim(),
    trimmedNonempty: z.string().trim().min(1),
    integer: z.number().int(),
    positiveInt: z.number().int().positive(),
    positiveNumber: z.number().positive(),
    optionalDict: z.record(z.string(), z.unknown()).optional(),
    unknownDict: z.record(z.string(), z.unknown()),
    optionalId200: z.string().min(1).max(200).optional(),
    optionalText200: z.string().max(200).optional(),
    trimmedId200: z.string().trim().min(1).max(200),
    isoDayShape: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    trimmedLabel120: z.string().trim().min(1).max(120),
    optionalText100: z.string().max(100).optional(),
    optionalText500: z.string().max(500).optional(),
    optionalTrimmedLabel120: z.string().trim().min(1).max(120).optional(),
    nonnegativeSafeInteger: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
    optionalTrimmedText200: z.string().trim().max(200).optional(),
    nonnegativeInteger: z.number().int().nonnegative(),
    optionalText300: z.string().max(300).optional(),
    optionalTrimmedLabel160: z.string().trim().min(1).max(160).optional(),
    optionalIsoDayShape: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    recordId: z.string().trim().min(1).max(200).refine(id => !id.includes('/'), 'Id cannot contain a slash'),
  };
  const values = [undefined, null, false, {}, [], '', ' ', ' id ', 'a/b', '2026-12-04', '2026-99-99', '2026-1-1',
    ...[99, 100, 101, 119, 120, 121, 159, 160, 161, 199, 200, 201, 299, 300, 301, 499, 500, 501].map(length => 'x'.repeat(length)),
    -1, 0, 1, 1.5, Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER + 1, NaN, Infinity];
  for (const [name, original] of Object.entries(originals)) {
    const replacement = shared[name as keyof typeof originals];
    for (const io of ['input', 'output'] as const) {
      assert.deepEqual(z.toJSONSchema(replacement, { io, unrepresentable: 'any' }), z.toJSONSchema(original, { io, unrepresentable: 'any' }), `${name} ${io}`);
    }
    for (const value of values) {
      const actual = replacement.safeParse(value);
      const expected = original.safeParse(value);
      assert.equal(actual.success, expected.success, `${name}: ${String(value)}`);
      if (actual.success && expected.success) assert.deepEqual(actual.data, expected.data, name);
      else if (!actual.success && !expected.success) assert.deepEqual(actual.error.issues, expected.error.issues, name);
    }
  }
});

import test from 'node:test';
import assert from 'node:assert/strict';
import type { Firestore } from '../server/db/firestore';
import { isSensitiveKey, listRecords, redact, redactLiveReport } from '../server/services/sandboxTools';
import { typesSource } from './helpers/typesSource';

test('live report redaction removes known sensitive keys recursively, not arbitrary text', () => {
  const result = redactLiveReport({ rows: [{ name: 'Vendor', bankDetails: { accountNumber: 'secret' }, contactTaxId: 'tax', BANK_ROUTING: 'routing', nested: { salaryCents: 123, safe: 'ok' } }], description: 'User-authored text is not classified' });
  assert.deepEqual(result, { rows: [{ name: 'Vendor', nested: { safe: 'ok' } }], description: 'User-authored text is not classified' });
});

test('live pagination never encodes a nested value as a cursor', async () => {
  const query = {
    where: () => query,
    orderBy: () => query,
    limit: () => query,
    get: async () => ({ docs: [
      { id: 'a', data: () => ({ workspaceId: 'w', name: { bankAccount: 'private' } }) },
      { id: 'b', data: () => ({ workspaceId: 'w', name: 'B' }) },
    ] }),
  };
  const db = { collection: () => query } as unknown as Firestore;
  await assert.rejects(listRecords(db, 'w', { collection: 'vendors', orderBy: { field: 'name' }, limit: 1 }, 'live-assistant'), /non-scalar/);
  await assert.rejects(listRecords(db, 'w', { collection: 'employees' }, 'live-assistant'), /Employee records are not available/);
  await assert.rejects(listRecords(db, 'w', { collection: 'vendors', fields: ['bankDetails'] }, 'live-assistant'), /field is not (available|readable)/);
});

// #1029: the writer/sandbox read tools return whole documents, so the same bank/salary/tax keys must be
// gone there too — at any depth, in any letter case, and in the key spellings an export can carry.
test('#1029 the sandbox read path strips employee pay, direct-deposit and vendor banking/tax keys at any depth', () => {
  const result = redact({
    name: 'Acme', amountCents: 1000,
    employee: { salaryCents: 500000, hourlyRateCents: 2500, preTaxDeductionsCents: 10000, bankAccountNumber: '0123456', routingNumber: '021000021', iban: 'IL000000', swift: 'BOFAUS3N', nationalId: '123' },
    vendor: { contactTaxId: 'tax-1', taxNumber: 'T-9', vatNumber: 'V-1', EIN: '12-3456', BANK_ROUTING: 'r', bankDetails: { accountNumber: 'secret', sortCode: '00-00-00' } },
    nested: { deeper: { bankAccount: 'x', note: 'keep me' } },
    apiToken: 'never', passwordHash: 'never',
  });
  const text = JSON.stringify(result);
  for (const secret of ['500000', '2500', '10000', '0123456', '021000021', 'IL000000', 'BOFAUS3N', 'tax-1', 'T-9', 'V-1', '12-3456', 'secret', '00-00-00', 'never']) {
    assert.ok(!text.includes(`"${secret}"`), `the sandbox read result still carries ${secret}: ${text}`);
  }
  assert.match(text, /"amountCents":1000/, 'ordinary amounts are still readable');
  assert.match(text, /"note":"keep me"/, 'a free-text note is not treated as a classified field');
});

// #1319 Phase 4 (#1029): identity and withholding keys are stripped too, and the test now looks for every value.
test('#1029 the sandbox read path strips national identity and withholding facts', () => {
  const result = redact({
    name: 'Dana', status: 'Active',
    nationalId: 'NID-123', SSN: '078-05-1120', social_security_number: 'SSN-2', passportNumber: 'P-77', dateOfBirth: '1990-01-02', dob: '1990-01-03',
    filingStatus: 'Married', allowances: 3, localTaxCode: 'NYC', bankDetails: { accountHolderName: 'Dana D', sortCode: '12-34-56' },
  });
  const text = JSON.stringify(result);
  for (const secret of ['NID-123', '078-05-1120', 'SSN-2', 'P-77', '1990-01-02', '1990-01-03', 'Married', 'NYC', 'Dana D', '12-34-56']) {
    assert.ok(!text.includes(`"${secret}"`), `the sandbox read result still carries ${secret}: ${text}`);
  }
  assert.ok(!/"allowances"/.test(text), 'allowances is gone');
  assert.deepEqual(result, { name: 'Dana', status: 'Active' });
});

// #1029: before this, `where salaryCents > n` + `count: true` read a hidden salary back one comparison at a time,
// because only credential-like names were refused as filter, sort or selected fields.
test('#1029 a hidden field cannot be filtered, sorted or selected (no comparison oracle)', async () => {
  const calls: string[] = [];
  const query = {
    where: (field: string) => { calls.push(field); return query; },
    orderBy: () => query, limit: () => query, startAfter: () => query,
    count: () => ({ get: async () => ({ data: () => ({ count: 1 }) }) }),
    get: async () => ({ docs: [] }),
  };
  const db = { collection: () => query } as unknown as Firestore;
  const attempts: Array<Record<string, unknown>> = [
    { collection: 'employees', where: [{ field: 'salaryCents', op: '>', value: 100000 }], count: true },
    { collection: 'employees', where: [{ field: 'filingStatus', op: '==', value: 'Married' }] },
    { collection: 'employees', orderBy: { field: 'hourlyRateCents' } },
    { collection: 'employees', fields: ['bankAccount'] },
    { collection: 'vendors', where: [{ field: 'bankDetails.iban', op: '>=', value: 'IL' }] },
    { collection: 'vendors', where: [{ field: 'contacts.tax_id', op: '==', value: 'x' }] },
    { collection: 'customers', orderBy: { field: 'TAX_ID' } },
  ];
  for (const attempt of attempts) {
    await assert.rejects(listRecords(db, 'w', attempt), /not readable/, JSON.stringify(attempt));
  }
  assert.deepEqual(calls, [], 'no refused filter ever reached the database');
  // ordinary filters still work
  await listRecords(db, 'w', { collection: 'employees', where: [{ field: 'status', op: '==', value: 'Active' }], count: true });
  assert.deepEqual(calls, ['workspaceId', 'status']);
});

// #1029 review gate (an allowlist in effect): every field of the person/party records the assistant can read is
// either reviewed as readable here or stripped by the sensitive-key rule. A new field fails this test until
// someone decides which it is — the denylist can no longer miss a new pay or banking field silently.
const REVIEWED_READABLE: Record<string, string[]> = {
  Employee: ['id', 'uid', 'workspaceId', 'name', 'email', 'role', 'payFrequency', 'status', 'department', 'state', 'lastPayDate', 'createdAt',
    'workerType', 'ptoHoursPerYear', 'ptoOpeningHours', 'ptoTaken', 'bankAccountType', 'payType', 'timeUid'],
  Vendor: ['id', 'uid', 'workspaceId', 'name', 'category', 'email', 'phone', 'billsExpected', 'type', 'status', 'pipelineStage', 'is1099',
    'isForeign', 'rating', 'tags', 'metadata', 'balanceCents', 'address', 'currency', 'deliveryMethod', 'contacts', 'noteLog', 'importBatchId'],
  Customer: ['id', 'uid', 'workspaceId', 'name', 'email', 'phone', 'status', 'balanceCents', 'pipelineStage', 'customerSegment',
    'expectedRevenueCents', 'probability', 'score', 'tags', 'metadata', 'notes', 'isForeign', 'address', 'currency', 'deliveryMethod',
    'linkedVendorId', 'groupId', 'contacts', 'noteLog', 'noReminders', 'noStatements', 'importBatchId'],
};
const MUST_BE_HIDDEN: Record<string, string[]> = {
  Employee: ['salaryCents', 'hourlyRateCents', 'preTaxDeductionsCents', 'deductions', 'bankRouting', 'bankAccount', 'filingStatus', 'allowances', 'localTaxCode'],
  Vendor: ['bankDetails'],
  Customer: ['portalToken', 'portalTokenAt'],
};

function topLevelFields(name: string): string[] {
  const source = typesSource();
  const start = source.search(new RegExp(`export interface ${name}\\b[^{]*\\{`));
  assert.ok(start >= 0, `interface ${name} not found`);
  let depth = 1;
  let line = '';
  const fields: string[] = [];
  for (let i = source.indexOf('{', start) + 1; i < source.length && depth > 0; i++) {
    const ch = source[i];
    if (ch === '\n') {
      const m = depth === 1 ? /^\s*([A-Za-z_]\w*)\??\s*:/.exec(line) : null;
      if (m) fields.push(m[1]);
      line = '';
      continue;
    }
    if (ch === '{') depth++;
    if (ch === '}') depth--;
    if (depth === 1 || (depth === 2 && ch === '{')) line += ch;
  }
  return fields;
}

test('#1029 every Employee / Vendor / Customer field is classified readable or hidden', () => {
  for (const [model, readable] of Object.entries(REVIEWED_READABLE)) {
    const fields = topLevelFields(model);
    assert.ok(fields.length > 10, `${model} fields were read`);
    for (const field of fields) {
      const hidden = isSensitiveKey(field);
      assert.ok(hidden || readable.includes(field),
        `${model}.${field} is new: review it, then add it to REVIEWED_READABLE or make isSensitiveKey hide it`);
      assert.ok(!(hidden && readable.includes(field)), `${model}.${field} is listed readable but is hidden`);
    }
    for (const field of MUST_BE_HIDDEN[model]) assert.ok(isSensitiveKey(field), `${model}.${field} must never reach the model`);
  }
});

/**
 * Phase 5 tenant-closure property test across workspaces A and B.
 * The code helper refuses every cross-workspace reference; the Postgres block proves the database
 * check catches the same attempt when the code check is bypassed with direct SQL.
 */
import assert from 'node:assert/strict';
import { before, describe, test } from 'node:test';
import crypto from 'node:crypto';
import fc from 'fast-check';
import pg from 'pg';
import {
  indexTenantRecords, tenantClosureProblems, tenantClosed,
  type TenantClosureTable, type TenantRecord,
} from '../areas/platform/domain/tenantClosure';

const url = process.env.LF_TEST_DATABASE_URL;
const TABLES: readonly TenantClosureTable[] = ['invoices', 'payments', 'bills'];

const RECORDS: readonly TenantRecord[] = [
  { table: 'customers', id: 'cust_a', workspaceId: 'ws_a' },
  { table: 'customers', id: 'cust_b', workspaceId: 'ws_b' },
  { table: 'vendors', id: 'vend_a', workspaceId: 'ws_a' },
  { table: 'vendors', id: 'vend_b', workspaceId: 'ws_b' },
  { table: 'invoices', id: 'inv_a', workspaceId: 'ws_a' },
  { table: 'invoices', id: 'inv_b', workspaceId: 'ws_b' },
];
const INDEX = indexTenantRecords(RECORDS);

const idArb = fc.constantFrom('', 'cust_a', 'cust_b', 'vend_a', 'vend_b', 'inv_a', 'inv_b', 'missing');
const workspaceArb = fc.constantFrom('ws_a', 'ws_b');
const allocationArb = fc.record({
  documentId: idArb,
  documentType: fc.constantFrom('invoice', 'bill'),
  amountCents: fc.integer({ min: 1, max: 100_000 }),
});

function documentArb(table: TenantClosureTable): fc.Arbitrary<Record<string, unknown>> {
  if (table === 'invoices') return fc.record({ customerId: idArb, amountCents: fc.integer({ min: 1, max: 100_000 }) });
  if (table === 'bills') return fc.record({ vendorId: idArb, amountCents: fc.integer({ min: 1, max: 100_000 }) });
  return fc.record({
    invoiceId: idArb,
    allocations: fc.array(allocationArb, { maxLength: 4 }),
    amountCents: fc.integer({ min: 1, max: 100_000 }),
  });
}

describe('phase 5: tenant-closure property across workspaces A and B', () => {
  test('code check refuses every existing reference that belongs to the other workspace', () => {
    let checked = 0;
    for (const table of TABLES) {
      fc.assert(fc.property(
        workspaceArb,
        documentArb(table),
        (workspaceId, data) => {
          const problems = tenantClosureProblems(table, data, workspaceId, INDEX);
          const expected = expectedCrossReferences(table, data, workspaceId);
          assert.deepEqual(
            problems.map(problem => `${problem.referenceTable}:${problem.referenceId}:${problem.referenceWorkspaceId}`).sort(),
            expected.sort(),
            `${table} in ${workspaceId}: ${JSON.stringify(data)}`,
          );
          assert.equal(tenantClosed(table, data, workspaceId, INDEX), expected.length === 0);
          checked += 1;
        },
      ), { seed: Number(process.env.LF_LONG_RUN_SEED || 70501), numRuns: Number(process.env.LF_LONG_RUN_STEPS || 30), verbose: 0 });
    }
    assert.ok(checked >= TABLES.length * 30);
  });

  test('a same-workspace reference is accepted and a cross-workspace one is refused in both directions', () => {
    assert.equal(tenantClosed('invoices', { customerId: 'cust_a' }, 'ws_a', INDEX), true);
    assert.equal(tenantClosed('invoices', { customerId: 'cust_b' }, 'ws_a', INDEX), false);
    assert.equal(tenantClosed('invoices', { customerId: 'cust_a' }, 'ws_b', INDEX), false);
    assert.equal(tenantClosed('bills', { vendorId: 'vend_a' }, 'ws_a', INDEX), true);
    assert.equal(tenantClosed('bills', { vendorId: 'vend_b' }, 'ws_a', INDEX), false);
    assert.equal(tenantClosed('payments', { invoiceId: 'inv_a', allocations: [] }, 'ws_a', INDEX), true);
    assert.equal(tenantClosed('payments', { invoiceId: 'inv_b', allocations: [] }, 'ws_a', INDEX), false);
    assert.equal(tenantClosed('payments', {
      allocations: [{ documentId: 'inv_b', documentType: 'invoice', amountCents: 100 }],
    }, 'ws_a', INDEX), false);
    assert.equal(tenantClosed('payments', {
      allocations: [{ documentId: 'inv_a', documentType: 'invoice', amountCents: 100 }],
    }, 'ws_a', INDEX), true);
  });
});

function expectedCrossReferences(table: TenantClosureTable, data: Record<string, unknown>, workspaceId: string): string[] {
  const out: string[] = [];
  const add = (refTable: string, id: unknown) => {
    if (typeof id !== 'string' || !id || id === 'missing') return;
    const record = RECORDS.find(record => record.table === refTable && record.id === id);
    if (record && record.workspaceId !== workspaceId) out.push(`${refTable}:${id}:${record.workspaceId}`);
  };
  if (table === 'invoices') add('customers', data.customerId);
  if (table === 'bills') add('vendors', data.vendorId);
  if (table === 'payments') {
    add('invoices', data.invoiceId);
    for (const raw of Array.isArray(data.allocations) ? data.allocations : []) {
      const allocation = raw as Record<string, unknown>;
      if ((allocation.documentType || 'invoice') === 'invoice') add('invoices', allocation.documentId);
    }
  }
  return out;
}

describe('phase 5: database check alone refuses cross-workspace references', { skip: !url && 'needs LF_TEST_DATABASE_URL' }, () => {
  const client = new pg.Client({ connectionString: url });
  const tag = crypto.randomBytes(4).toString('hex');
  const wsA = `tc_a_${tag}`;
  const wsB = `tc_b_${tag}`;

  before(async () => {
    await client.connect();
    await client.query('begin');
    await client.query(
      `insert into public.workspaces (id, data) values
         ($1, jsonb_build_object('uid', 'tc_owner_a', 'name', 'Tenant A', 'currency', 'USD', 'members', jsonb_build_array('tc_owner_a'), 'roles', jsonb_build_object('tc_owner_a', 'owner'))),
         ($2, jsonb_build_object('uid', 'tc_owner_b', 'name', 'Tenant B', 'currency', 'USD', 'members', jsonb_build_array('tc_owner_b'), 'roles', jsonb_build_object('tc_owner_b', 'owner')))`,
      [wsA, wsB],
    );
    await client.query(
      `insert into public.customers (id, data) values
         ('cust_tc_a_${tag}', jsonb_build_object('workspaceId', $1::text, 'name', 'Cedar A')),
         ('cust_tc_b_${tag}', jsonb_build_object('workspaceId', $2::text, 'name', 'Cedar B'))`,
      [wsA, wsB],
    );
    await client.query(
      `insert into public.vendors (id, data) values
         ('vend_tc_a_${tag}', jsonb_build_object('workspaceId', $1::text, 'name', 'Pine A')),
         ('vend_tc_b_${tag}', jsonb_build_object('workspaceId', $2::text, 'name', 'Pine B'))`,
      [wsA, wsB],
    );
    await client.query(
      `insert into public.invoices (id, data) values
         ('inv_tc_a_${tag}', jsonb_build_object('workspaceId', $1::text, 'customerId', 'cust_tc_a_${tag}', 'number', 'A-1', 'status', 'draft')),
         ('inv_tc_b_${tag}', jsonb_build_object('workspaceId', $2::text, 'customerId', 'cust_tc_b_${tag}', 'number', 'B-1', 'status', 'draft'))`,
      [wsA, wsB],
    );
  });

  async function refused(sql: string, params: unknown[], constraint: string): Promise<void> {
    await client.query('savepoint cross_ref');
    try {
      await client.query(sql, params);
      assert.fail(`expected ${constraint} to refuse the cross-workspace row`);
    } catch (error) {
      const pgError = error as { code?: string; constraint?: string; message?: string };
      assert.equal(pgError.code, '23514', pgError.message);
      assert.equal(pgError.constraint, constraint, pgError.message);
    } finally {
      await client.query('rollback to savepoint cross_ref');
    }
  }

  test('invoice to customer, bill to vendor and payment to invoice fail in Postgres even with the code check bypassed', async () => {
    await refused(
      `insert into public.invoices (id, data) values ($1, jsonb_build_object('workspaceId', $2::text, 'customerId', $3::text, 'status', 'draft'))`,
      [`inv_bad_cust_${tag}`, wsA, `cust_tc_b_${tag}`],
      'invoices_customer_same_workspace_check',
    );
    await refused(
      `insert into public.bills (id, data) values ($1, jsonb_build_object('workspaceId', $2::text, 'vendorId', $3::text, 'status', 'draft'))`,
      [`bill_bad_vend_${tag}`, wsA, `vend_tc_b_${tag}`],
      'bills_vendor_same_workspace_check',
    );
    await refused(
      `insert into public.payments (id, data) values ($1, jsonb_build_object('workspaceId', $2::text, 'invoiceId', $3::text, 'amountCents', 100))`,
      [`pay_bad_inv_${tag}`, wsA, `inv_tc_b_${tag}`],
      'payments_invoice_same_workspace_check',
    );
    await refused(
      `insert into public.payments (id, data) values ($1, jsonb_build_object('workspaceId', $2::text, 'allocations', jsonb_build_array(jsonb_build_object('documentId', $3::text, 'documentType', 'invoice', 'amountCents', 100))))`,
      [`pay_bad_alloc_${tag}`, wsA, `inv_tc_b_${tag}`],
      'payments_invoice_same_workspace_check',
    );
    // The matching same-workspace rows are accepted.
    await client.query(
      `insert into public.invoices (id, data) values ($1, jsonb_build_object('workspaceId', $2::text, 'customerId', $3::text, 'status', 'draft'))`,
      [`inv_ok_${tag}`, wsA, `cust_tc_a_${tag}`],
    );
    await client.query(
      `insert into public.bills (id, data) values ($1, jsonb_build_object('workspaceId', $2::text, 'vendorId', $3::text, 'status', 'draft'))`,
      [`bill_ok_${tag}`, wsA, `vend_tc_a_${tag}`],
    );
    await client.query(
      `insert into public.payments (id, data) values ($1, jsonb_build_object('workspaceId', $2::text, 'allocations', jsonb_build_array(jsonb_build_object('documentId', $3::text, 'documentType', 'invoice', 'amountCents', 100))))`,
      [`pay_ok_${tag}`, wsA, `inv_tc_a_${tag}`],
    );
  });
});

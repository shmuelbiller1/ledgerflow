/**
 * Tenant closure (phase 5): a document's reference may only point to a record in its own workspace.
 * This pure helper is the code check used by tests and services; the database migration
 * 20270102010000_tenant_closure_constraints.sql adds the same rule as per-row Postgres checks.
 */

export type TenantClosureTable = 'invoices' | 'payments' | 'bills';

export interface TenantRecord {
  table: 'customers' | 'vendors' | 'invoices' | 'bills';
  id: string;
  workspaceId: string;
}

export interface TenantClosureProblem {
  table: TenantClosureTable;
  referenceTable: 'customers' | 'vendors' | 'invoices';
  referenceId: string;
  referenceWorkspaceId: string | null;
  workspaceId: string | null;
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function recordKey(table: string, id: string): string {
  return `${table}\u0000${id}`;
}

export function indexTenantRecords(records: readonly TenantRecord[]): Map<string, string> {
  return new Map(records.map(record => [recordKey(record.table, record.id), record.workspaceId]));
}

/** Cross-workspace references in one document row. Missing references are left to the code layer. */
export function tenantClosureProblems(
  table: TenantClosureTable,
  data: Record<string, unknown>,
  workspaceId: string | null,
  index: ReadonlyMap<string, string>,
): TenantClosureProblem[] {
  const out: TenantClosureProblem[] = [];
  const check = (referenceTable: 'customers' | 'vendors' | 'invoices', rawId: unknown) => {
    const id = text(rawId);
    if (!id || !workspaceId) return;
    const found = index.get(recordKey(referenceTable, id));
    if (found === undefined) return;
    if (found !== workspaceId) {
      out.push({ table, referenceTable, referenceId: id, referenceWorkspaceId: found, workspaceId });
    }
  };

  if (table === 'invoices') {
    check('customers', data.customerId);
  } else if (table === 'bills') {
    check('vendors', data.vendorId);
  } else {
    check('invoices', data.invoiceId);
    const allocations = Array.isArray(data.allocations) ? data.allocations : [];
    for (const raw of allocations) {
      const allocation = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
      const kind = text(allocation.documentType) || 'invoice';
      if (kind === 'invoice') check('invoices', allocation.documentId);
    }
  }
  return out;
}

/** True when the document has no cross-workspace reference in the given record index. */
export function tenantClosed(
  table: TenantClosureTable,
  data: Record<string, unknown>,
  workspaceId: string | null,
  index: ReadonlyMap<string, string>,
): boolean {
  return tenantClosureProblems(table, data, workspaceId, index).length === 0;
}

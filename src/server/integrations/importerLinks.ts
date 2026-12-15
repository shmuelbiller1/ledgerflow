/**
 * Transaction-phase-safe `externalEntityLinks` deduplication & lineage helpers
 * for external importers and bank/document syncs (`#1073 §3 INT-1`).
 *
 * Preserves the strict Firestore/PostgreSQL transaction invariant:
 *   1. Pre-read existing `externalEntityLinks` rows during the transaction READ phase.
 *   2. Write claimed `externalEntityLinks` rows (or delete undone ones) during the WRITE phase.
 */
import crypto from 'node:crypto';
import type { Firestore, Transaction } from '../db/firestore';
import type { ImportKind } from '../../lib/recordImport';
import type { IntegrationProvider } from './connectionVault';
import {
  externalEntityLinkDocId,
  type ExternalEntityKey,
  type ExternalEntityLinkRecord,
  type ExternalLinkEntityType,
} from './externalLinks';

function hashPayload(value: unknown): string {
  const canonical = JSON.stringify(value, (_k, v) => {
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      return Object.fromEntries(Object.entries(v as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b)));
    }
    return v;
  });
  return crypto.createHash('sha256').update(canonical ?? 'null', 'utf8').digest('hex').slice(0, 32);
}

export function mapImportKindToExternalEntityType(kind: ImportKind): ExternalLinkEntityType {
  switch (kind) {
    case 'customers':
      return 'customer';
    case 'vendors':
      return 'vendor';
    case 'items':
      return 'inventoryItem';
    case 'accounts':
      return 'chartAccount';
  }
}

/**
 * Extracts an explicit external source ID from a raw import row if present
 * (`externalId`, `sourceId`, `qboId`, `xeroId`, `stripeId`, `shopifyId`).
 */
export function resolveImportRowExternalId(rawRow: Record<string, unknown> | undefined): string | null {
  if (!rawRow) return null;
  for (const key of ['externalId', 'sourceId', 'qboId', 'xeroId', 'stripeId', 'shopifyId']) {
    const val = rawRow[key];
    if (typeof val === 'string' && val.trim().length > 0 && val.trim().length <= 240) {
      return val.trim();
    }
  }
  return null;
}

/** `prepareImport` numbers the first data row as 2; its row number maps to a zero-based source row. */
export function rawImportRowForPreparedRow<T>(rows: readonly T[], preparedRowNumber: number): T | undefined {
  const index = preparedRowNumber - 2;
  return Number.isInteger(index) && index >= 0 ? rows[index] : undefined;
}

/**
 * Pre-reads canonical `externalEntityLinks` documents inside the READ phase of a transaction `t`
 * so callers can skip already-linked external records before performing any writes.
 */
export async function readExistingExternalLinksInTx(
  db: Firestore,
  tx: Transaction,
  keys: readonly ExternalEntityKey[],
): Promise<Map<string, ExternalEntityLinkRecord>> {
  const out = new Map<string, ExternalEntityLinkRecord>();
  if (keys.length === 0) return out;

  const uniqueDocIds = [...new Set(keys.map(k => externalEntityLinkDocId(k)))];
  for (let i = 0; i < uniqueDocIds.length; i += 200) {
    const chunk = uniqueDocIds.slice(i, i + 200);
    const refs = chunk.map(id => db.collection('externalEntityLinks').doc(id));
    const snaps = await tx.getAll(...refs);
    for (const snap of snaps) {
      if (snap.exists) {
        const data = snap.data() as ExternalEntityLinkRecord | undefined;
        if (data) out.set(snap.id, data);
      }
    }
  }
  return out;
}

/**
 * Writes a canonical `externalEntityLinks` record during the WRITE phase of a transaction `t`.
 */
export function writeExternalEntityLinkInTx(
  db: Firestore,
  tx: Transaction,
  input: ExternalEntityKey & {
    internalId: string;
    externalVersion?: string | null;
    payloadForHash?: unknown;
    nowIso: string;
  },
): ExternalEntityLinkRecord {
  const id = externalEntityLinkDocId(input);
  const record: ExternalEntityLinkRecord = {
    id,
    workspaceId: input.workspaceId,
    provider: input.provider,
    connectionId: input.connectionId,
    entityType: input.entityType,
    externalId: input.externalId.trim(),
    internalId: input.internalId,
    externalVersion: input.externalVersion ?? null,
    contentHash: input.payloadForHash !== undefined ? hashPayload(input.payloadForHash) : null,
    syncRevision: 1,
    syncedAt: input.nowIso,
    createdAt: input.nowIso,
    updatedAt: input.nowIso,
  };
  tx.set(db.collection('externalEntityLinks').doc(id), record);
  return record;
}

/**
 * Deletes `externalEntityLinks` rows by their deterministic IDs during the WRITE phase (e.g. undo / bank removal).
 */
export function deleteExternalEntityLinksByDocIdsInTx(
  db: Firestore,
  tx: Transaction,
  linkDocIds: readonly string[],
): void {
  for (const docId of linkDocIds) {
    if (docId) {
      tx.delete(db.collection('externalEntityLinks').doc(docId));
    }
  }
}

export function normalizeImporterProvider(raw?: string): IntegrationProvider {
  if (raw === 'webhook_custom') return 'custom';
  if (
    raw === 'quickbooks' ||
    raw === 'xero' ||
    raw === 'shopify' ||
    raw === 'stripe' ||
    raw === 'plaid' ||
    raw === 'gocardless' ||
    raw === 'custom' ||
    raw === 'csv_import'
  ) {
    return raw;
  }
  return 'csv_import';
}

export type ExternalLinkAuditScope = Omit<ExternalEntityKey, 'externalId'>;

export interface ExternalLinkAuditEntry {
  linkId: string;
  externalId: string;
  internalId: string;
  expectedExternalId: string | null;
  status: 'verified' | 'mismatch' | 'unknown';
}

export interface ExternalLinkAuditReport {
  scope: ExternalLinkAuditScope;
  counts: { total: number; checked: number; verified: number; mismatch: number; unknown: number };
  entries: ExternalLinkAuditEntry[];
}

/**
 * Build a read-only link audit for one exact workspace/provider/connection/entity scope.
 * A missing source ID is reported as `unknown`, never as a verified match. The callback receives
 * the full scoped link so source evidence is not looked up by internal ID alone.
 */
export async function buildExternalLinkAuditReport(
  links: readonly ExternalEntityLinkRecord[],
  scope: ExternalLinkAuditScope,
  expectedExternalId: (link: Readonly<ExternalEntityLinkRecord>) => string | null | Promise<string | null>,
): Promise<ExternalLinkAuditReport> {
  const scoped = links.filter(link =>
    link.workspaceId === scope.workspaceId &&
    link.provider === scope.provider &&
    link.connectionId === scope.connectionId &&
    link.entityType === scope.entityType,
  );
  const entries: ExternalLinkAuditEntry[] = [];
  for (const link of scoped) {
    const rawExpected = await expectedExternalId(link);
    const expected = typeof rawExpected === 'string' && rawExpected.trim() ? rawExpected.trim() : null;
    const status = expected === null ? 'unknown' : link.externalId.trim() === expected ? 'verified' : 'mismatch';
    entries.push({ linkId: link.id, externalId: link.externalId, internalId: link.internalId, expectedExternalId: expected, status });
  }
  entries.sort((a, b) => a.externalId.localeCompare(b.externalId) || a.linkId.localeCompare(b.linkId));
  const verified = entries.filter(entry => entry.status === 'verified').length;
  const mismatch = entries.filter(entry => entry.status === 'mismatch').length;
  const unknown = entries.filter(entry => entry.status === 'unknown').length;
  return {
    scope: { ...scope },
    counts: { total: entries.length, checked: verified + mismatch, verified, mismatch, unknown },
    entries,
  };
}

/** Query the exact link scope and return its report without changing any link or source record. */
export async function auditExternalEntityLinks(
  db: Firestore,
  scope: ExternalLinkAuditScope,
  expectedExternalId: (link: Readonly<ExternalEntityLinkRecord>) => string | null | Promise<string | null>,
): Promise<ExternalLinkAuditReport> {
  const snap = await db.collection('externalEntityLinks')
    .where('workspaceId', '==', scope.workspaceId)
    .where('provider', '==', scope.provider)
    .where('connectionId', '==', scope.connectionId)
    .where('entityType', '==', scope.entityType)
    .get();
  return buildExternalLinkAuditReport(snap.docs.map(doc => doc.data() as ExternalEntityLinkRecord), scope, expectedExternalId);
}

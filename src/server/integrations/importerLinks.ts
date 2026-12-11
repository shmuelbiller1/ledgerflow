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

/**
 * W2: safe discrepancy check for external entity links imported with the old (buggy) implementation.
 *
 * The old implementation used r.row - 1 instead of r.row - 2, causing each row's external ID to be
 * linked to the NEXT row's record. This function identifies links where the external ID doesn't match
 * the record's expected external ID, flagging them for manual review rather than auto-repair.
 *
 * @param links - the external entity links to check
 * @param expectedExternalId - a function that returns the expected external ID for a given internal ID
 * @returns an array of discrepancies, each with the link ID, external ID, internal ID, expected external ID, and linked internal ID
 */
export interface ExternalLinkDiscrepancy {
  linkId: string;
  externalId: string;
  internalId: string;
  expectedExternalId: string | null;
  linkedInternalId: string;
}

/**
 * Check external entity links for discrepancies (W2 regression).
 * This is a READ-ONLY check that flags incorrect links without modifying them.
 */
export function findExternalLinkDiscrepancies(
  links: ExternalEntityLinkRecord[],
  expectedExternalId: (internalId: string) => string | null,
): ExternalLinkDiscrepancy[] {
  const discrepancies: ExternalLinkDiscrepancy[] = [];
  for (const link of links) {
    const expected = expectedExternalId(link.internalId);
    if (expected !== null && link.externalId !== expected) {
      discrepancies.push({
        linkId: link.id,
        externalId: link.externalId,
        internalId: link.internalId,
        expectedExternalId: expected,
        linkedInternalId: link.internalId,
      });
    }
  }
  return discrepancies;
}

import crypto from 'node:crypto';
import type { Firestore, Transaction } from '../db/firestore';
import type { IntegrationProvider } from './connectionVault';

export const EXTERNAL_LINK_ENTITY_TYPES = [
  'customer',
  'vendor',
  'invoice',
  'bill',
  'payment',
  'creditNote',
  'vendorCredit',
  'transaction',
  'chartAccount',
  'inventoryItem',
  'bankLine',
  'document',
] as const;

export type ExternalLinkEntityType = typeof EXTERNAL_LINK_ENTITY_TYPES[number];

/** Where a linked record came from: a connected app, or `vault` for a file someone put in the Vault themselves. */
export type ExternalLinkProvider = IntegrationProvider | 'vault' | 'partner';

export interface ExternalEntityKey {
  workspaceId: string;
  provider: ExternalLinkProvider;
  connectionId: string;
  entityType: ExternalLinkEntityType;
  externalId: string;
}

export interface ExternalEntityLinkRecord extends ExternalEntityKey {
  id: string;
  internalId: string;
  externalVersion: string | null;
  contentHash: string | null;
  syncRevision?: number;
  syncedAt: string;
  createdAt: string;
  updatedAt: string;
}

/**
 * Computes the canonical deterministic primary key for an external entity link so concurrent
 * connector retries collide on the exact same document ID in both PostgreSQL and `MemoryDb`.
 */
export function externalEntityLinkDocId(key: ExternalEntityKey): string {
  const tuple = [
    key.workspaceId.trim(),
    key.provider,
    key.connectionId.trim(),
    key.entityType,
    key.externalId.trim(),
  ].join('\u001f');
  const digest = crypto.createHash('sha256').update(tuple, 'utf8').digest('hex').slice(0, 40);
  return `extlink_${digest}`;
}

export type ClaimExternalLinkResult =
  | { status: 'linked_existing'; link: ExternalEntityLinkRecord; changed: boolean }
  | { status: 'claimed_new'; link: ExternalEntityLinkRecord };

/**
 * Atomically checks or claims a canonical `(workspaceId, provider, connectionId, entityType, externalId)`
 * identity inside an active database transaction.
 *
 * - If the external entity has already been linked to an `internalId`, returns `linked_existing`
 *   with that canonical `internalId` (preventing duplicate imports on webhook/cursor replays).
 * - Otherwise claims the link to `proposedInternalId` and returns `claimed_new`.
 */
type ClaimInput = ExternalEntityKey & {
  proposedInternalId: string;
  externalVersion?: string | null;
  contentHash?: string | null;
  now?: Date;
};

export async function claimExternalEntityLinkInTx(db: Firestore, tx: Transaction, input: ClaimInput): Promise<ClaimExternalLinkResult> {
  const { save, ...result } = await prepareExternalEntityLinkClaim(db, tx, input);
  save();
  return result;
}

/** The claim with its reading done and its saving still to do: a transaction reads everything before it saves anything. */
export async function prepareExternalEntityLinkClaim(db: Firestore, tx: Transaction, input: ClaimInput): Promise<ClaimExternalLinkResult & { save: () => void }> {
  if (!input.externalId.trim() || !input.proposedInternalId.trim()) {
    throw Object.assign(new Error('externalId and proposedInternalId are required'), { status: 400, code: 'INVALID_INPUT' });
  }
  const id = externalEntityLinkDocId(input);
  const ref = db.collection('externalEntityLinks').doc(id);
  const snap = await tx.get(ref);
  const nowIso = (input.now ?? new Date()).toISOString();
  const existing = snap.data() as ExternalEntityLinkRecord | undefined;

  if (existing) {
    const versionChanged = input.externalVersion !== undefined && input.externalVersion !== existing.externalVersion;
    const hashChanged = input.contentHash !== undefined && input.contentHash !== existing.contentHash;
    const changed = versionChanged || hashChanged;
    if (!changed) {
      return { status: 'linked_existing', link: existing, changed: false, save: () => undefined };
    }
    const updated: ExternalEntityLinkRecord = {
      ...existing,
      externalVersion: input.externalVersion !== undefined ? input.externalVersion : existing.externalVersion,
      contentHash: input.contentHash !== undefined ? input.contentHash : existing.contentHash,
      syncRevision: (existing.syncRevision ?? 1) + 1,
      syncedAt: nowIso,
      updatedAt: nowIso,
    };
    return { status: 'linked_existing', link: updated, changed: true, save: () => { tx.set(ref, updated); } };
  }

  const created: ExternalEntityLinkRecord = {
    id,
    workspaceId: input.workspaceId.trim(),
    provider: input.provider,
    connectionId: input.connectionId.trim(),
    entityType: input.entityType,
    externalId: input.externalId.trim(),
    internalId: input.proposedInternalId.trim(),
    externalVersion: input.externalVersion ?? null,
    contentHash: input.contentHash ?? null,
    syncRevision: 1,
    syncedAt: nowIso,
    createdAt: nowIso,
    updatedAt: nowIso,
  };
  return { status: 'claimed_new', link: created, save: () => { tx.set(ref, created); } };
}

export async function resolveInternalIdForExternalEntity(
  db: Firestore,
  key: ExternalEntityKey,
): Promise<ExternalEntityLinkRecord | null> {
  const id = externalEntityLinkDocId(key);
  const snap = await db.collection('externalEntityLinks').doc(id).get();
  const data = snap.data() as ExternalEntityLinkRecord | undefined;
  if (!data || data.workspaceId !== key.workspaceId) return null;
  return data;
}

export const findExternalEntityLink = resolveInternalIdForExternalEntity;

export async function claimExternalEntityLink(
  db: Firestore,
  input: Parameters<typeof claimExternalEntityLinkInTx>[2],
): Promise<ClaimExternalLinkResult> {
  return db.runTransaction(tx => claimExternalEntityLinkInTx(db, tx, input));
}

export async function listExternalLinksForInternalEntity(
  db: Firestore,
  workspaceId: string,
  entityType: ExternalLinkEntityType,
  internalId: string,
): Promise<ExternalEntityLinkRecord[]> {
  const snap = await db
    .collection('externalEntityLinks')
    .where('workspaceId', '==', workspaceId)
    .where('entityType', '==', entityType)
    .where('internalId', '==', internalId)
    .get();
  return snap.docs
    .map(doc => doc.data() as ExternalEntityLinkRecord)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

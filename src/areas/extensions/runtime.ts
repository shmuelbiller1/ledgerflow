/**
 * EXT-1 / DA-04 (Issue #1073 §5): Capability-Scoped Extension Execution Runtime.
 *
 * Extensions never receive raw `getDb()` or `ledgerDoor` access:
 *  1. `store` reads and writes `extensionRecords` strictly scoped to `(ctx.workspaceId, extension.id)`.
 *  2. `getOwnedRecord` / `updateOwnedRecord` enforce `extension.meta.ownedCollections` and verify
 *     that every touched document belongs to `ctx.workspaceId`.
 *  3. Any ledger posting flows through the registered `ExtensionPostingPort`, which executes the
 *     core journal/posting service inside the active command transaction so every period lock,
 *     minor-unit balance invariant, audit log, and outbox event is enforced identically.
 */
import { createHash } from 'node:crypto';
import type { z } from 'zod';
import type { CommandContext, CommandRole } from '../server/commands/types';
import type { DocumentData, DocumentReference, Transaction } from '../server/db/firestore';
import type { ExtensionManifest } from './contract';
import { modulesWords } from '../locales/areas/modules';

const READABLE_DOMAIN_COLLECTIONS = new Set([
  'loans',
  'chartAccounts',
  'customers',
  'vendors',
  'projects',
  'invoices',
  'bills',
  'transactions',
]);

export interface ExtensionBalancedEntryLine {
  accountId: string;
  amountCents: number;
  description?: string;
}

export interface ExtensionBalancedEntrySpec {
  date?: string;
  description: string;
  lines: readonly ExtensionBalancedEntryLine[];
  operationType: string;
  auditAction: string;
  auditDetails?: Record<string, unknown>;
}

export interface ExtensionPostingPort {
  postBalancedEntry(
    ctx: CommandContext,
    tx: Transaction,
    extensionId: string,
    spec: ExtensionBalancedEntrySpec,
  ): Promise<{ transactionId: string }>;
}

let activePostingPort: ExtensionPostingPort | null = null;

export function registerExtensionPostingPort(port: ExtensionPostingPort): void {
  activePostingPort = port;
}

const MAX_EXTENSION_SEGMENT_LENGTH = 240;
const MAX_EXTENSION_KEY_LENGTH = 1024;

function validateSegment(raw: string, label: string): string {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MAX_EXTENSION_SEGMENT_LENGTH || /[\s/]/.test(trimmed)) {
    throw new Error(modulesWords.t('runtime.invalidExtensionStorage', { label }));
  }
  return trimmed;
}

function validateExtensionKey(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MAX_EXTENSION_KEY_LENGTH) {
    throw new Error(modulesWords.t('runtime.invalidKeyExtensionStorage'));
  }
  return trimmed;
}

/**
 * Escapes only `%`, `:`, and ASCII control characters so colon-delimited composite extension keys
 * stay collision-free without 6x UTF-8 percent-encoding expansion on non-ASCII/Hebrew identifiers.
 */
export function encodeExtensionKeySegment(segment: string): string {
  let out = '';
  for (let i = 0; i < segment.length; i++) {
    const ch = segment[i];
    const code = segment.charCodeAt(i);
    if (ch === '%') out += '%25';
    else if (ch === ':') out += '%3A';
    else if (code <= 0x1f || code === 0x7f) out += `%${code.toString(16).padStart(2, '0').toUpperCase()}`;
    else out += ch;
  }
  return out;
}

export function safeExtensionKeySegment(segment: string, maxEncodedLength = 350): string {
  const encoded = encodeExtensionKeySegment(segment);
  if (encoded.length <= maxEncodedLength) return encoded;
  return `sha256_${createHash('sha256').update(segment, 'utf8').digest('hex')}`;
}

export function decodeExtensionKeySegment(encoded: string): string {
  return encoded.replace(/%(?:25|3A|[01][0-9A-F]|7F)/gi, match =>
    String.fromCharCode(Number.parseInt(match.slice(1), 16)),
  );
}

/**
 * Derives a collision-resistant, Unicode-preserving document ID for `public.extensionRecords`.
 * Never uses lossy ASCII character replacement so distinct non-ASCII keys (e.g. Hebrew IDs)
 * remain distinct rows while preserving the exact `key` inside `data.key`.
 */
export function extensionRecordDocId(workspaceId: string, extensionId: string, key: string): string {
  const ws = validateSegment(workspaceId, 'workspaceId');
  const ext = validateSegment(extensionId, 'extensionId');
  const cleanKey = validateExtensionKey(key);
  const digest = createHash('sha256')
    .update(`${ws.length}:${ws}\0${ext.length}:${ext}\0${cleanKey.length}:${cleanKey}`, 'utf8')
    .digest('hex');
  return `extrec_${digest}`;
}

export interface ExtensionScopedStore {
  get<T extends Record<string, unknown> = Record<string, unknown>>(key: string): Promise<T | null>;
  put(key: string, value: Record<string, unknown>, nowIso?: string): Promise<void>;
  delete(key: string): Promise<void>;
  list(keyPrefix?: string): Promise<Array<{ key: string; value: Record<string, unknown> }>>;
}

export interface ExtensionContext<TSettings = Record<string, unknown>> {
  readonly extensionId: string;
  readonly workspaceId: string;
  readonly actor: string;
  readonly email?: string;
  readonly role: CommandRole;
  readonly settings: TSettings;
  readonly store: ExtensionScopedStore;
  readWorkspaceRecord(collectionName: string, id: string): Promise<Record<string, unknown> | null>;
  getOwnedRecord<T extends Record<string, unknown> = Record<string, unknown>>(
    collectionName: string,
    id: string,
  ): Promise<{ ref: DocumentReference; data: T } | null>;
  updateOwnedRecord(
    collectionName: string,
    ref: DocumentReference,
    patch: Record<string, unknown>,
  ): void;
  postBalancedLedgerEntry(spec: ExtensionBalancedEntrySpec): Promise<{ transactionId: string }>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function resolveExtensionSettings<TSettings extends z.ZodTypeAny>(
  workspace: Record<string, unknown>,
  extension: Pick<ExtensionManifest<TSettings>, 'id' | 'settingsSchema'>,
): z.output<TSettings> {
  const allSettings = isRecord(workspace.extensionSettings) ? workspace.extensionSettings : {};
  const raw = isRecord(allSettings[extension.id]) ? allSettings[extension.id] : {};
  return extension.settingsSchema.parse(raw);
}

export function createExtensionScopedStore(
  ctx: Pick<CommandContext, 'db' | 'workspaceId'>,
  tx: Transaction | null,
  extensionId: string,
): ExtensionScopedStore {
  const workspaceId = ctx.workspaceId;
  const coll = ctx.db.collection('extensionRecords');

  return {
    async get<T extends Record<string, unknown> = Record<string, unknown>>(key: string): Promise<T | null> {
      const ref = coll.doc(extensionRecordDocId(workspaceId, extensionId, key));
      const snap = tx ? await tx.get(ref) : await ref.get();
      const data = snap.data();
      if (!snap.exists || !data || data.workspaceId !== workspaceId || data.extensionId !== extensionId) {
        return null;
      }
      return (isRecord(data.value) ? { ...(data.value as T) } : null);
    },

    async put(key: string, value: Record<string, unknown>, nowIso = new Date().toISOString()): Promise<void> {
      if (!isRecord(value)) throw new Error(modulesWords.t('runtime.extensionRecordValueMustBe'));
      const cleanKey = validateExtensionKey(key);
      const docId = extensionRecordDocId(workspaceId, extensionId, cleanKey);
      const ref = coll.doc(docId);
      const payload: DocumentData = {
        id: docId,
        workspaceId,
        extensionId,
        key: cleanKey,
        value: { ...value },
        updatedAt: nowIso,
      };
      if (tx) tx.set(ref, payload, { merge: true });
      else await ref.set(payload, { merge: true });
    },

    async delete(key: string): Promise<void> {
      const ref = coll.doc(extensionRecordDocId(workspaceId, extensionId, key));
      if (tx) tx.delete(ref);
      else await ref.delete();
    },

    async list(keyPrefix = ''): Promise<Array<{ key: string; value: Record<string, unknown> }>> {
      const query = coll.where('workspaceId', '==', workspaceId);
      const snap = tx ? await tx.get(query) : await query.get();
      const matches: Array<{ key: string; value: Record<string, unknown> }> = [];
      for (const doc of snap.docs) {
        const data = doc.data();
        if (!data || data.workspaceId !== workspaceId || data.extensionId !== extensionId) continue;
        const key = typeof data.key === 'string' ? data.key : '';
        if (keyPrefix && !key.startsWith(keyPrefix)) continue;
        if (isRecord(data.value)) matches.push({ key, value: { ...data.value } });
      }
      matches.sort((a, b) => a.key.localeCompare(b.key));
      return matches;
    },
  };
}

export function createExtensionContext<TSettings extends z.ZodTypeAny>(
  ctx: CommandContext,
  tx: Transaction | null,
  extension: ExtensionManifest<TSettings>,
): ExtensionContext<z.output<TSettings>> {
  const owned = new Set(extension.meta.ownedCollections || []);
  const store = createExtensionScopedStore(ctx, tx, extension.id);
  const settings = resolveExtensionSettings(ctx.workspace, extension);

  return {
    extensionId: extension.id,
    workspaceId: ctx.workspaceId,
    actor: ctx.actor,
    email: ctx.email,
    role: ctx.role,
    settings,
    store,

    async readWorkspaceRecord(collectionName: string, id: string): Promise<Record<string, unknown> | null> {
      if (!READABLE_DOMAIN_COLLECTIONS.has(collectionName)) {
        throw new Error(modulesWords.t('runtime.extensionMayNotReadCollection', { id: extension.id, collectionName }));
      }
      const ref = ctx.db.collection(collectionName).doc(id);
      const snap = tx ? await tx.get(ref) : await ref.get();
      const data = snap.data();
      if (!snap.exists || !data || data.workspaceId !== ctx.workspaceId) return null;
      return { ...data, id: snap.id };
    },

    async getOwnedRecord<T extends Record<string, unknown> = Record<string, unknown>>(
      collectionName: string,
      id: string,
    ): Promise<{ ref: DocumentReference; data: T } | null> {
      if (!owned.has(collectionName)) {
        throw new Error(modulesWords.t('runtime.extensionDoesNotOwnCollection', { id: extension.id, collectionName }));
      }
      const ref = ctx.db.collection(collectionName).doc(id);
      const snap = tx ? await tx.get(ref) : await ref.get();
      const data = snap.data() as T | undefined;
      if (!snap.exists || !data || data.workspaceId !== ctx.workspaceId) return null;
      return { ref, data };
    },

    updateOwnedRecord(collectionName: string, ref: DocumentReference, patch: Record<string, unknown>): void {
      if (!owned.has(collectionName)) {
        throw new Error(modulesWords.t('runtime.extensionDoesNotOwnCollection', { id: extension.id, collectionName }));
      }
      if (!tx) {
        throw new Error(modulesWords.t('runtime.extensionCannotMutateOutsideCommand', { id: extension.id, collectionName }));
      }
      const safePatch = { ...patch };
      delete safePatch.workspaceId;
      delete safePatch.id;
      tx.update(ref, safePatch);
    },

    async postBalancedLedgerEntry(spec: ExtensionBalancedEntrySpec): Promise<{ transactionId: string }> {
      if (!tx) {
        throw new Error(modulesWords.t('runtime.extensionCannotPostLedgerEntries', { id: extension.id }));
      }
      if (!activePostingPort) {
        throw new Error(modulesWords.t('runtime.extensionpostingportHasNotBeenInitialized'));
      }
      return activePostingPort.postBalancedEntry(ctx, tx, extension.id, spec);
    },
  };
}

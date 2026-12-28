/**
 * FLO-5: one restorable archive of a person's business history (owner's request, 29 Nov).
 *
 * Export: every workspace the person owns (the full server backup), the uploaded files themselves (their
 * data, checked against the backup's checksums), Flo's memory and settings for each of those workspaces,
 * and the person's own templates. Signed by this server (HMAC with SYSTEM_SALT), so an edited archive is
 * refused. The archive says plainly what is NOT in it and why (members, keys, bank connections, ...).
 *
 * Import, into a NEW account: the person first creates the workspaces they want filled; each archived
 * workspace is restored into one they own. Every record gets a new id (and every reference to it is
 * rewritten), because the deleted account's workspaces keep their ids for the 30-day recovery window.
 * Ownership, membership and permissions are never taken from the file: the importer owns what they import.
 */
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { id200, z } from '../../lib/validation';
import { extensionRegistry } from '../../extensions/loader';
import { extensionRecordDocId } from '../../extensions/runtime';
import { transactionRunner } from '../db/pg/commandStage';
import type { CommandDefinition } from '../commands/types';
import { CommandRefusal } from '../utils/commandExecutor';
import type { Firestore, Transaction } from '../db/firestore';
import type { Runner } from '../db/pg/sql';
import { backupHmacSecret, exportWorkspaceBackup, isStoredFile, NOT_IN_BACKUP, restoreWorkspaceBackup, type RestoreResult } from './workspaceRestoreService';
import { clearMessages, clearMessagesInTransaction, exportChats, exportMessages, importChats, importMessages, readKeepChats, readMemorySettings, saveKeepChats, saveKeepChatsInTransaction, saveMemorySettings } from './conversationStore';

export const ARCHIVE_KIND = 'ledgerflow-account-archive';
export const ARCHIVE_VERSION = 1;

/** What an archive never carries, and why; shown to the person before export and after import. */
export const NOT_IN_ARCHIVE: Record<string, string> = {
  ...NOT_IN_BACKUP,
  signIn: 'your password, two-step sign-in and recovery codes: set them up again in the new account',
  sessions: 'signed-in devices and sessions',
  sharedWorkspaces: 'workspaces you only belong to (someone else owns them): ask their owner for access again',
  billing: 'your plan, payments and AI credits stay with the billing system',
  payments: 'online payment (Stripe) connections: connect them again',
};

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** The signature over everything in the archive except the signature itself. */
export function signArchive(body: Record<string, unknown>): string {
  return createHmac('sha256', backupHmacSecret()).update(`${ARCHIVE_KIND}|${sha256(JSON.stringify(body))}`, 'utf8').digest('hex');
}

const sameSignature = (given: unknown, body: Record<string, unknown>) => {
  if (typeof given !== 'string') return false;
  const a = Buffer.from(given, 'utf8');
  const b = Buffer.from(signArchive(body), 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
};

/** The archive's shape; each workspace and the template list carry their own signature (checked on import). */
export function verifyArchive(archive: unknown): archive is ArchiveBody {
  return isRecord(archive) && archive.kind === ARCHIVE_KIND && archive.schemaVersion === ARCHIVE_VERSION && Array.isArray(archive.workspaces);
}

/**
 * Each workspace is signed on its own (Codex #1072), so the screen can send only the workspace being imported:
 * a big account no longer has to fit the whole archive into one upload.
 */
export function verifyWorkspacePart(ws: unknown): ws is ArchivedWorkspace {
  if (!isRecord(ws)) return false;
  const { signature, ...body } = ws;
  return sameSignature(signature, body);
}
const verifyTemplates = (templates: unknown, signature: unknown): templates is Array<Record<string, unknown>> =>
  Array.isArray(templates) && sameSignature(signature, { templates });

interface ArchivedWorkspace {
  id: string;
  name: string;
  backup: Record<string, unknown>;
  /** document id → the stored file (data URI or URL), each matching the backup's fileSha256 */
  files: Record<string, string>;
  floMemory?: { settings: unknown; keepChats?: boolean; chats?: Array<{ id: string; title: string; createdAt: string; updatedAt: string }>; messages: Array<{ seq: number; role: 'user' | 'assistant'; content: string; createdAt: string; chatId?: string }> };
  /** Over the import upload limit (IMPORT_LIMIT_BYTES): exported, but the screen warns it cannot be imported in one piece. */
  tooLargeToImport?: boolean;
  signature?: string;
}
interface ArchiveBody {
  kind: typeof ARCHIVE_KIND;
  schemaVersion: typeof ARCHIVE_VERSION;
  exportedAt: string;
  workspaces: ArchivedWorkspace[];
  templates: Array<Record<string, unknown>>;
  templatesSignature?: string;
  notInArchive: Record<string, string>;
}

/** The import upload limit (the 50 MB body limit, with room for the request around it). */
export const IMPORT_LIMIT_BYTES = 48 * 1024 * 1024;
/** Room left in the request for the part's signature, the templates and the JSON envelope. */
const IMPORT_ENVELOPE_BYTES = 2 * 1024 * 1024;

const ownsWorkspace = (data: Record<string, unknown>, uid: string) =>
  data.uid === uid || ((data.roles || {}) as Record<string, string>)[uid] === 'owner';

/** The whole archive for one person: every workspace they own, its files and Flo memory, their templates. */
export async function exportAccountArchive(db: Firestore, pool: Runner | undefined, uid: string): Promise<ArchiveBody> {
  const owned = new Map<string, Record<string, unknown>>();
  for (const snap of [
    await db.collection('workspaces').where('uid', '==', uid).get(),
    await db.collection('workspaces').where('members', 'array-contains', uid).get(),
  ]) for (const d of snap.docs) if (ownsWorkspace(d.data() || {}, uid) && d.data()?.status !== 'pending_deletion') owned.set(d.id, d.data() || {});

  const workspaces: ArchivedWorkspace[] = [];
  for (const [id, data] of owned) {
    const backup = await exportWorkspaceBackup(db, id, uid);
    const files: Record<string, string> = {};
    const listed = new Map(((backup.attachments as Array<{ id: string; fileSha256?: string }>) || []).map(a => [a.id, a.fileSha256]));
    for (const d of (await db.collection('documents').where('workspaceId', '==', id).get()).docs) {
      const doc = d.data() || {};
      // only files the backup listed, unchanged since (the same checksum)
      if (isStoredFile(doc) && listed.get(d.id) === sha256(String(doc.fileUrl))) files[d.id] = String(doc.fileUrl);
    }
    // a file changed or deleted between the backup and this read is never silently left out (Codex #1072)
    const missing = [...listed.keys()].filter(fileId => !(fileId in files));
    if (missing.length) throw new ArchiveError(409, `${missing.length} attached file(s) changed while the archive was being made; nothing was downloaded. Try again.`);
    const floMemory = pool ? { settings: await readMemorySettings(pool, id, uid), keepChats: await readKeepChats(pool, id, uid), chats: await exportChats(pool, id, uid), messages: await exportMessages(pool, id, uid) } : undefined;
    const part: ArchivedWorkspace = { id, name: String(data.name || id), backup, files, ...(floMemory ? { floMemory } : {}) };
    // measured in UTF-8 bytes as the request carries it, with room for the signature, templates and envelope (CodeRabbit #1072)
    if (Buffer.byteLength(JSON.stringify(part), 'utf8') + IMPORT_ENVELOPE_BYTES > IMPORT_LIMIT_BYTES) part.tooLargeToImport = true;
    workspaces.push({ ...part, signature: signArchive(part as unknown as Record<string, unknown>) });
  }
  const templates = (await db.collection('customTemplates').where('uid', '==', uid).get()).docs.map(d => {
    const { uid: _owner, ...rest } = d.data() || {};
    return { id: d.id, ...rest };
  });
  return { kind: ARCHIVE_KIND, schemaVersion: ARCHIVE_VERSION, exportedAt: new Date().toISOString(), workspaces, templates,
    templatesSignature: signArchive({ templates }), notInArchive: NOT_IN_ARCHIVE };
}

const newId = () => randomBytes(10).toString('hex');
const PUBLIC_TOKEN = /^(?:payment|portal|public|share|view|access)Token$/i;
const CONNECTION_FIELD = /^(?:stripe|plaid|connect|payout|bankFeed)/i;
/** Permissions granted to people (approval delegations) belong to the old business and are never copied (Codex #1072). */
const PERMISSION_FIELD = /delegat/i;

/** Every record id in a backup gets a new one; every string equal to an old id is rewritten (references too). */
export function remapBackupIds(backup: Record<string, unknown>, targetWorkspaceId: string, newOwnerUid?: string): { backup: Record<string, unknown>; ids: Map<string, string> } {
  const ids = new Map<string, string>();
  const oldWorkspace = isRecord(backup.workspace) ? String(backup.workspace.id) : '';
  // ids built from the workspace ("<workspaceId>_2026-03" for a month's period) keep that shape, so the services
  // that address them by it still find them (Codex #1072); every other id is new
  const nextId = (old: string) => oldWorkspace && old.startsWith(`${oldWorkspace}_`) ? `${targetWorkspaceId}${old.slice(oldWorkspace.length)}` : newId();
  for (const [key, value] of Object.entries(backup)) {
    // a dimension node's id is its code ("L1"), which entries carry as their label: it stays as it is (Codex #1072)
    // extensionRecords derive deterministic IDs from (workspaceId, extensionId, key) after referenced IDs remap
    if (!Array.isArray(value) || key === 'attachments' || key === 'dimensionNodes' || key === 'extensionRecords') continue;
    for (const item of value) if (isRecord(item) && typeof item.id === 'string' && item.id) ids.set(item.id, nextId(item.id));
  }
  for (const a of (backup.attachments as Array<{ id?: unknown }>) || []) if (typeof a?.id === 'string' && !ids.has(a.id)) ids.set(a.id, nextId(a.id));
  // a compound id ("<ws>_stage_invoice_<invoiceId>") also carries a record's id: rebuild it with that record's new id,
  // so the services that build the same id from the new record find it (Codex #1072)
  const firstPass = new Map(ids);
  for (const [old, mapped] of firstPass) {
    if (!(oldWorkspace && old.startsWith(`${oldWorkspace}_`))) continue;
    // the longest other record id this one ends with is the record it is built from
    let hit: [string, string] | undefined;
    for (const [inner, innerMapped] of firstPass) {
      if (inner !== old && inner.length >= 4 && old.endsWith(`_${inner}`) && (!hit || inner.length > hit[0].length)) hit = [inner, innerMapped];
    }
    if (hit) ids.set(old, `${old.slice(0, old.length - hit[0].length).replace(oldWorkspace, targetWorkspaceId)}${hit[1]}`);
    else ids.set(old, mapped);
  }
  // every id is remapped (Codex #1072), and rewritten only where a reference belongs (a field named id/…Id/…Ids/…Ref,
  // or a settings map of ids), so a quantity, code or name that happens to read the same is left alone
  // `repostKey` names the inventory item a posted stock-cost correction belongs to (Codex #1072)
  const ID_FIELD = /(?:^id|Id|Ids|ID|Ref|Refs|^repostKey)$/;
  // a settings map whose values are ids (defaultAccountMappings: { ar: "1100" }) is rewritten whatever its keys are called (Codex #1072)
  const ID_MAP = /(?:Mappings?|AccountIds|IdMap)$/;
  // entries and rules name their project in `project` / `targetProject` (no Id suffix): rewritten only when the value
  // is an archived project's id, so a project typed as a plain label stays as it is (Codex #1072)
  const projectIds = new Set(((backup.projects as Array<{ id?: unknown }>) || []).map(p => p?.id).filter((x): x is string => typeof x === 'string'));
  const PROJECT_FIELD = /^(?:project|targetProject)$/;
  const rewrite = (v: unknown, key = '', inIdMap = false): unknown => {
    if (typeof v === 'string') {
      // the old workspace id is rewritten only where a reference belongs: a name that reads the same stays (CodeRabbit #1072)
      if (v === oldWorkspace && (inIdMap || ID_FIELD.test(key))) return targetWorkspaceId;
      if (PROJECT_FIELD.test(key) && projectIds.has(v)) return ids.get(v) ?? v;
      const mapped = ids.get(v);
      // only where a reference belongs, whatever the id's length: a code or name that reads the same as an id keeps its text (Codex #1072)
      return mapped !== undefined && (inIdMap || ID_FIELD.test(key)) ? mapped : v;
    }
    if (Array.isArray(v)) return v.map(x => rewrite(x, key, inIdMap));
    // public-link credentials (an invoice's paymentToken, a customer's portalToken) are never copied: two records
    // with one link would let the old invoice answer the new one's link (Codex #1072); new ones are made when sent
    if (isRecord(v)) {
      const childInMap = inIdMap || ID_MAP.test(key);
      return Object.fromEntries(Object.entries(v).filter(([k]) => !PUBLIC_TOKEN.test(k)).map(([k, x]) => [ids.get(k) ?? k, rewrite(x, k, childInMap)]));
    }
    return v;
  };
  const { metadata: _metadata, ...rest } = backup;
  // the stock-cost repost queue names its inventory item in `key`, not an …Id field: remap it too, or the pending
  // corrections would be marked done against an item that is not there (Codex #1072)
  if (Array.isArray(rest.repostQueue)) {
    rest.repostQueue = (rest.repostQueue as Array<Record<string, unknown>>).map(row =>
      typeof row?.key === 'string' && ids.has(row.key) ? { ...row, key: ids.get(row.key) } : row);
  }
  const out = rewrite(rest) as Record<string, unknown>;
  // an entry link stores its two transactions as `a` and `b`: both ends follow the transactions (Codex #1072)
  if (Array.isArray(out.documentRecords)) {
    out.documentRecords = (out.documentRecords as Array<Record<string, unknown>>).map(row => row?.kind === 'entryLink'
      ? { ...row, ...(typeof row.a === 'string' && ids.has(row.a) ? { a: ids.get(row.a) } : {}), ...(typeof row.b === 'string' && ids.has(row.b) ? { b: ids.get(row.b) } : {}) }
      : row);
  }
  // recurring schedules post as the person who made them; after import that is the importing owner, or the
  // schedules would look active but never post (Codex #1072)
  const oldOwner = isRecord(backup.workspace) && typeof backup.workspace.uid === 'string' ? backup.workspace.uid : '';
  if (newOwnerUid && oldOwner && Array.isArray(out.recurring)) {
    out.recurring = (out.recurring as Array<Record<string, unknown>>).map(rule => rule?.uid === oldOwner ? { ...rule, uid: newOwnerUid } : rule);
  }
  // payment and bank connections belong to the old business and are never carried (Codex #1072): a copied Stripe
  // payout account would send the new workspace's invoice payments to it
  const ws = Object.fromEntries(Object.entries(isRecord(out.workspace) ? out.workspace : {}).filter(([k]) => !CONNECTION_FIELD.test(k) && !PERMISSION_FIELD.test(k)));
  out.workspace = { ...ws, id: targetWorkspaceId };
  if (Array.isArray(out.extensionRecords)) {
    const rawRows = Array.isArray(rest.extensionRecords)
      ? (rest.extensionRecords as Array<Record<string, unknown>>)
      : [];
    out.extensionRecords = (out.extensionRecords as Array<Record<string, unknown>>).map((row, idx) => {
      if (!isRecord(row) || typeof row.key !== 'string') return row;
      const rawRow = isRecord(rawRows[idx]) ? rawRows[idx] : undefined;
      const origExtensionId = typeof rawRow?.extensionId === 'string'
        ? rawRow.extensionId
        : (typeof row.extensionId === 'string' ? row.extensionId : '');
      if (!origExtensionId) return row;
      const rawVal = isRecord(rawRow?.value) ? (rawRow.value as Record<string, unknown>) : undefined;
      const ext = extensionRegistry.get(origExtensionId);
      const nextKey = ext?.remapRecordKey
        ? ext.remapRecordKey(row.key, rawVal, oldId => ids.get(oldId))
        : row.key;
      let nextValue = row.value;
      if (isRecord(row.value) && rawVal) {
        const literalOverrides: Record<string, unknown> = {};
        if (origExtensionId === 'vertical-accounting' && row.key.startsWith('revenue:')) {
          literalOverrides.contractId = rawVal.contractId ?? null;
          literalOverrides.periodId = rawVal.periodId ?? null;
        }
        if (typeof rawVal.eventId === 'string') {
          literalOverrides.eventId = rawVal.eventId;
        }
        if (Object.keys(literalOverrides).length > 0) {
          nextValue = { ...row.value, ...literalOverrides };
        }
      }
      const nextDocId = extensionRecordDocId(targetWorkspaceId, origExtensionId, nextKey);
      return {
        ...row,
        id: nextDocId,
        workspaceId: targetWorkspaceId,
        extensionId: origExtensionId,
        key: nextKey,
        value: nextValue,
      };
    });
  }
  return { backup: out, ids };
}

export class ArchiveError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

export interface ImportResult {
  workspaces: Array<{ from: string; into: string; name: string; restored: RestoreResult; files: number; floMessages: number }>;
  templates: number;
  notRestored: Record<string, string>;
}

/**
 * Restores a signed archive into the importer's account. `into` maps each archived workspace id to a
 * workspace the importer owns (made beforehand); archived workspaces left out are not imported.
 */
export async function importAccountArchive(db: Firestore, pool: Runner | undefined, user: { uid: string; email?: string }, archive: unknown,
  into: Record<string, string>, tx?: Transaction): Promise<ImportResult> {
  if (!verifyArchive(archive)) throw new ArchiveError(400, 'This is not an archive exported by this server; nothing was imported.');
  // a changed template list is refused before anything is written, never quietly skipped (Codex #1072)
  if (archive.templates !== undefined && !verifyTemplates(archive.templates, archive.templatesSignature)) {
    throw new ArchiveError(400, 'The templates in this archive were changed after export; nothing was imported.');
  }
  const result: ImportResult = { workspaces: [], templates: 0, notRestored: NOT_IN_ARCHIVE };
  const targets = new Set<string>();
  for (const [from, target] of Object.entries(into)) {
    const ws = archive.workspaces.find(w => w.id === from);
    if (!ws) throw new ArchiveError(400, `The archive has no workspace ${from}.`);
    if (!verifyWorkspacePart(ws)) throw new ArchiveError(400, 'This is not an unchanged archive exported by this server; nothing was imported.');
    if (targets.has(target)) throw new ArchiveError(400, 'Each archived workspace needs its own target workspace.');
    targets.add(target);
    // read through the command's own transaction when there is one, never a second connection (Codex #1072)
    const ref = db.collection('workspaces').doc(target);
    const data = (tx ? await tx.get(ref) : await ref.get()).data();
    if (!data || !ownsWorkspace(data, user.uid)) throw new ArchiveError(403, `You do not own workspace ${target}; create it first, then import into it.`);
  }
  for (const [from, target] of Object.entries(into)) {
    const ws = archive.workspaces.find(w => w.id === from)!;
    const { backup, ids } = remapBackupIds(ws.backup, target, user.uid);
    // the files go back as the document records they were, each checked against the archived checksum
    const listed = new Map(((ws.backup.attachments as Array<Record<string, unknown>>) || []).map(a => [String(a.id), a]));
    const fileDocs: Array<Record<string, unknown>> = [];
    for (const [docId, fileUrl] of Object.entries(ws.files)) {
      const entry = listed.get(docId);
      if (!entry || entry.fileSha256 !== sha256(fileUrl)) throw new ArchiveError(400, `File ${docId} does not match its checksum; nothing was imported.`);
      const { fileSha256: _sum, fileInBackup: _in, id: _id, ...details } = entry;
      const remapped = remapBackupIds({ workspace: { id: ws.id }, x: [details] }, target).backup.x as Array<Record<string, unknown>>;
      fileDocs.push({ ...Object.fromEntries(Object.entries(remapped[0]).map(([k, v]) => [k, typeof v === 'string' ? ids.get(v) ?? v : v])), id: ids.get(docId) ?? newId(), fileUrl });
    }
    const documentRecords = [...((backup.documentRecords as unknown[]) || []), ...fileDocs];
    const { attachments: _list, ...withoutList } = backup;
    // the archive's signature was checked above, so its closed-month dates are trusted like a signed backup's (Codex #1072)
    const restored = await restoreWorkspaceBackup(db, target, { ...withoutList, documentRecords }, user, tx, { files: true, trusted: true });
    let floMessages = 0;
    if (pool && ws.floMemory) {
      const settings = ws.floMemory.settings as Parameters<typeof saveMemorySettings>[3];
      if (isRecord(settings)) await saveMemorySettings(pool, target, user.uid, settings);
      // the archive's messages replace what this person has saved in the target, so importing twice never doubles them
      if (tx) await clearMessagesInTransaction(pool, target, user.uid);
      else await clearMessages(pool, target, user.uid);
      // the keeping switch comes back too; an old archive without it means keeping is on
      const keepChats = ws.floMemory.keepChats !== false;
      if (tx) await saveKeepChatsInTransaction(pool, target, user.uid, keepChats);
      else await saveKeepChats(pool, target, user.uid, keepChats);
      const msgs = [...ws.floMemory.messages].sort((a, b) => a.seq - b.seq);
      const chats = ws.floMemory.chats ?? (msgs.length ? [{ id: 'legacy', title: '', createdAt: msgs[0].createdAt, updatedAt: msgs[msgs.length - 1].createdAt }] : []);
      await importChats(pool, target, user.uid, chats);
      // each message keeps its own date, so retention and shortening count from when it was written (Codex #1072)
      await importMessages(pool, target, user.uid, msgs);
      floMessages = msgs.length;
    }
    result.workspaces.push({ from, into: target, name: ws.name, restored, files: fileDocs.length, floMessages });
  }
  // templates come back once per account: a fixed id per (person, template), so importing a second workspace
  // rewrites the same rows instead of adding copies (Codex #1072)
  const templates = archive.templates ?? [];
  for (const t of templates) {
    const { id: oldId, ...rest } = t;
    const ref = db.collection('customTemplates').doc(`tpl_${sha256(`${user.uid}|${String(oldId)}`).slice(0, 24)}`);
    if (tx) tx.set(ref, { ...rest, uid: user.uid }); else await ref.set({ ...rest, uid: user.uid });
    result.templates++;
  }
  return result;
}

// ---- the import is a registered command (POST /api/v1/commands/account.importarchive): the workspace it fills is
// the command's workspace, so the command door checks that the caller owns it, audits it and makes it idempotent ----
/** `from` names the archived workspace to fill this one with; left out, only the personal templates are restored (Codex #1072). */
export const importArchiveInput = z.object({ archive: z.unknown(), from: id200.optional() }).strict();

export const importArchiveCommand: CommandDefinition<typeof importArchiveInput, ImportResult> = {
  name: 'account.importarchive', apiKeyScope: 'write:workspaces',
  peopleOnly: true,
  input: importArchiveInput,
  roles: ['owner'],
  async handler(ctx, tx, input) {
    const runner = (tx as unknown as { [transactionRunner]?: () => Runner })[transactionRunner]?.();
    try {
      return await importAccountArchive(ctx.db, runner, { uid: ctx.actor, email: ctx.email }, input.archive, input.from ? { [input.from]: ctx.workspaceId } : {}, tx);
    } catch (err) {
      if (err instanceof ArchiveError) throw new CommandRefusal(err.message, err.status, err.status === 403 ? 'FORBIDDEN' : 'INVALID_INPUT');
      throw err;
    }
  },
  async preview(_ctx, input) {
    return input.from
      ? { title: 'Import a workspace from your archive', lines: [`Replace this workspace's records with archived workspace ${input.from}`, 'Its files, your Flo memory and your templates come back too; members, keys and bank connections do not'] }
      : { title: 'Import your templates from your archive', lines: ['Only your personal templates are restored; no workspace records change'] };
  },
  audit() { return null; },
  inverse() { return null; },
  risk: 'high',
  describe: {
    sentence: 'Fill a workspace you own from your signed full-account archive (books, files, Flo memory, templates); do not use it to undo one record.',
    example: { archive: { kind: ARCHIVE_KIND, schemaVersion: 1 }, from: 'ws_old' },
    refusals: [
      { code: 'INVALID_INPUT', when: 'The archive was changed after export, or has no such workspace.', next: 'Use the unchanged file from "Download full archive".' },
      { code: 'ROLE_REQUIRED', when: 'The caller does not own this workspace.', next: 'Create a workspace, then import into it.' },
    ],
  },
};

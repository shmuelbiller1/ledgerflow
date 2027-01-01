import { inOneSaving, workspaceIn } from '../db/oneSaving';
import type { DocumentData, Firestore, Transaction } from '../db/firestore';
import { RATES_KIND } from '../../areas/work/domain/timeEntries';
import { workspaceRole } from '../../lib/periodLock';
import { cleanContacts, MAX_NOTES, parseTags, type ContactNote, type ContactPerson } from '../../lib/contacts';
import { writeServerAuditLog } from './auditLogService';
import { contactInPlace, detailsOfBoth, meansAnother, onOneList, REFERENCES, SCHEDULED, type PartySide, type Reference } from './contactReferences';
import { rowsNaming } from './namedRows';
import { codeFrom, linkRowRef, portalWorldFrom } from './publicLinkCodes';

/**
 * Merge duplicate contacts (Y-23 BA-01). Everything that points at the duplicate moves to the
 * contact that is kept: documents, payments, schedules and the contact references on ledger
 * entries. No amount changes. The kept contact keeps its own details and takes the duplicate's
 * where its own are empty; people, tags and notes are combined. The duplicate is deleted. One
 * database transaction, in the audit log. Owners and accountants only.
 */

import { contactsLookAlike } from '../../lib/contactLikeness';

export class ContactMergeError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
    this.name = 'ContactMergeError';
  }
}

export type { PartySide } from './contactReferences';

const SIDES: Record<PartySide, { party: string; label: string; refs: Reference[]; recurring: string[][] }> = {
  customer: { party: 'customers', label: 'customer', refs: REFERENCES.customer, recurring: SCHEDULED.customer },
  vendor: { party: 'vendors', label: 'vendor', refs: REFERENCES.vendor, recurring: SCHEDULED.vendor },
};

const ADMIN_ROLES = ['owner', 'accountant'];
const WRITER_ROLES = ['owner', 'accountant', 'bookkeeper'];
const NOUNS: Record<string, string> = {
  deals: 'deal', leads: 'lead', invoices: 'invoice', estimates: 'estimate', creditNotes: 'credit note', payments: 'payment', transactions: 'ledger entry',
  bills: 'bill', vendorCredits: 'vendor credit', purchaseOrders: 'purchase order', recurring: 'recurring schedule',
  customers: 'customer link', documents: 'time entry', stockMoves: 'stock movement', dimensionNodes: 'consignment location',
  journalEntries: 'ledger entry', inventory: 'product', chartAccounts: 'inner account', autoRules: 'bank rule', budgets: 'budget', fixedAssets: 'asset',
  loans: 'loan', reconciliations: 'bank statement', bankLines: 'bank line', workspaces: 'default setting', openingBalance: 'opening balance', savedRecords: 'saved record',
};
/** Kept as they are on the kept contact, never copied from the duplicate. */
const OWN_FIELDS = new Set(['id', 'workspaceId', 'uid', 'createdAt', 'updatedAt', 'status', 'importBatchId', 'name', 'contacts', 'tags', 'noteLog',
  // a portal link moves with its scope, or not at all (below)
  'portalToken', 'portalTokenAt', 'portalWorldId']);

const isEmpty = (v: unknown) => v === undefined || v === null || v === '' || (Array.isArray(v) && v.length === 0);

/** A copy of `data` with the value at `path` replaced (nested objects copied, not mutated). */
function withPath(data: DocumentData, path: string[], value: unknown): DocumentData {
  const [head, ...rest] = path;
  if (rest.length === 0) return { ...data, [head]: value };
  const inner = (data[head] && typeof data[head] === 'object' && !Array.isArray(data[head])) ? data[head] as DocumentData : {};
  return { ...data, [head]: withPath(inner, rest, value) };
}

function readPath(data: DocumentData, path: string[]): unknown {
  let cur: unknown = data;
  for (const p of path) cur = cur && typeof cur === 'object' ? (cur as DocumentData)[p] : undefined;
  return cur;
}

/** The kept contact's fields after the merge (pure, exported for tests). */
export function mergedPartyFields(keep: DocumentData, dup: DocumentData, note: ContactNote): DocumentData {
  const out: DocumentData = {};
  for (const [key, value] of Object.entries(dup)) {
    if (key === 'metadata') {
      // both copies' details: the kept one's own stand, and no return, warranty or credit limit of either is lost
      const own = (keep.metadata && typeof keep.metadata === 'object' && !Array.isArray(keep.metadata)) ? keep.metadata as DocumentData : {};
      const theirs = (value && typeof value === 'object' && !Array.isArray(value)) ? value as DocumentData : {};
      const merged = detailsOfBoth(own, theirs);
      if (Object.keys(merged).length) out.metadata = merged;
      continue;
    }
    if (!OWN_FIELDS.has(key) && isEmpty(keep[key]) && !isEmpty(value)) out[key] = value;
  }
  const people = [...((keep.contacts as ContactPerson[]) || []), ...((dup.contacts as ContactPerson[]) || [])];
  const seen = new Set<string>();
  const contacts = cleanContacts(people).filter(p => {
    const key = (p.email || p.name).toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  if (contacts.length) out.contacts = contacts;
  const tags = parseTags([...((keep.tags as string[]) || []), ...((dup.tags as string[]) || [])].join(','));
  if (tags.length) out.tags = tags;
  const notes = [note, ...((keep.noteLog as ContactNote[]) || []), ...((dup.noteLog as ContactNote[]) || [])]
    .sort((a, b) => String(b.at).localeCompare(String(a.at)))
    .slice(0, MAX_NOTES);
  out.noteLog = notes;
  return out;
}

export interface MergeInput {
  workspaceId: string;
  uid: string;
  email?: string;
  side: PartySide;
  keepId: string;
  mergeId: string;
  /** The person confirmed the two are the same business although they share no name, email or tax number. */
  confirmSameBusiness?: boolean;
}

export async function mergeContacts(db: Firestore, input: MergeInput, outerTx?: Transaction): Promise<{ kept: string; removed: string; moved: Record<string, number> }> {
  const side = SIDES[input.side];
  if (input.keepId === input.mergeId) throw new ContactMergeError(400, 'Choose two different contacts');

  return inOneSaving(db, outerTx, async t => {
    const hasExternalEntityLinks = typeof t.tablesExist === 'function'
      ? await t.tablesExist('externalEntityLinks')
      : (await db.tables()).has('externalEntityLinks');
    const workspace = await workspaceIn(db, t, input.workspaceId);
    if (!workspace) throw new ContactMergeError(404, 'Workspace not found');
    if (!ADMIN_ROLES.includes(workspaceRole(workspace, input.uid))) throw new ContactMergeError(403, 'Only owners and accountants merge contacts');
    const keepRef = db.collection(side.party).doc(input.keepId);
    const dupRef = db.collection(side.party).doc(input.mergeId);
    const [keepSnap, dupSnap] = await Promise.all([t.get(keepRef), t.get(dupRef)]);
    const keep = keepSnap.data();
    const dup = dupSnap.data();
    // another workspace's contact answers like a missing one
    if (!keep || keep.workspaceId !== input.workspaceId || !dup || dup.workspaceId !== input.workspaceId) {
      throw new ContactMergeError(404, `${side.label[0].toUpperCase()}${side.label.slice(1)} not found`);
    }
    // two records that share no name word, email or tax number are probably different companies: merging them
    // moves every document and cannot be undone, so it needs an explicit confirmation, whoever drafted it
    if (!input.confirmSameBusiness && !contactsLookAlike(keep, dup)) {
      throw new ContactMergeError(409, `"${String(dup.name || input.mergeId)}" and "${String(keep.name || input.keepId)}" share no name, email or tax number, so they look like two different companies. Confirm they are the same business to merge them.`);
    }
    const keepName = String(keep.name || '');
    const updates = new Map<string, { collection: string; id: string; data: DocumentData }>();

    for (const ref of side.refs) {
      const snap = await t.get(db.collection(ref.collection).where('workspaceId', '==', input.workspaceId).where(ref.path.join('.'), '==', input.mergeId));
      for (const d of snap.docs) {
        const key = `${ref.collection}/${d.id}`;
        // a supplier's payment, or a note on an invoice, may hold the same id
        const holder = ref.path.length > 1 ? readPath(d.data(), ref.path.slice(0, -1)) : d.data();
        if (meansAnother((holder ?? {}) as DocumentData, ref.path.at(-1)!, input.side)) continue;
        let next = withPath(updates.get(key)?.data || d.data(), ref.path, input.keepId);
        if (ref.name && next[ref.name] !== undefined) next = { ...next, [ref.name]: keepName };
        updates.set(key, { collection: ref.collection, id: d.id, data: next });
      }
    }
    if (side.party === 'vendors') {
      // a vendor links to one customer: if the kept vendor already has one, the duplicate's link is dropped
      const keptLink = await t.get(db.collection('customers').where('workspaceId', '==', input.workspaceId).where('linkedVendorId', '==', input.keepId));
      if (!keptLink.empty) {
        for (const [key, u] of updates) {
          if (u.collection === 'customers') updates.set(key, { ...u, data: { ...u.data, linkedVendorId: '' } });
        }
      }
    }
    const schedules = await t.get(db.collection('recurring').where('workspaceId', '==', input.workspaceId));
    for (const d of schedules.docs) {
      let data = d.data();
      let hit = false;
      for (const path of side.recurring) {
        if (readPath(data, path) === input.mergeId) {
          data = withPath(data, path, input.keepId);
          // the template's name follows its party, as the documents' do
          const namePath = [...path.slice(0, -1), `${side.label}Name`];
          if (readPath(data, namePath) !== undefined) data = withPath(data, namePath, keepName);
          hit = true;
        }
      }
      if (hit) updates.set(`recurring/${d.id}`, { collection: 'recurring', id: d.id, data });
    }

    // the customer's hourly rate, price list and sales rep
    const settings: DocumentData = {};
    if (side.party === 'customers') {
      const rates = await t.get(db.collection('documents').doc(`${input.workspaceId}_${RATES_KIND}`));
      const byCustomer = rates.data()?.rates?.customers as Record<string, number> | undefined;
      if (byCustomer && byCustomer[input.mergeId] !== undefined) {
        const { [input.mergeId]: rate, ...others } = byCustomer;
        const data = rates.data() as DocumentData;
        updates.set(`documents/${rates.id}`, { collection: 'documents', id: rates.id, data: { ...data, rates: { ...data.rates, customers: { ...others, [input.keepId]: others[input.keepId] ?? rate } } } });
      }
      for (const field of ['priceLists', 'salesReps'] as const) {
        const lists = workspace[field];
        if (Array.isArray(lists) && lists.some(l => l?.customerIds?.includes(input.mergeId))) settings[field] = onOneList(lists, input.keepId, input.mergeId);
      }
    }

    // and whatever else names it: a project's subcontractor, a supplier's price or a buyer's own code kept on an item, a field added after this was written
    const others = (await rowsNaming(db, input.workspaceId, input.mergeId)).filter(r => r.table !== side.party || (r.id !== input.keepId && r.id !== input.mergeId));
    const elsewhere = others.length ? await t.getAll(...others.map(r => db.collection(r.table).doc(r.id))) : [];
    elsewhere.forEach((snap, i) => {
      const { table, id } = others[i], key = `${table}/${id}`, data = updates.get(key)?.data || snap.data();
      if (data?.workspaceId !== input.workspaceId) return;
      const next = contactInPlace(data, input.side, input.mergeId, { id: input.keepId, name: keepName });
      if (JSON.stringify(next) !== JSON.stringify(data)) updates.set(key, { collection: table, id, data: next });
    });

    const externalLinkDocs = hasExternalEntityLinks
      ? (await t.get(
          db.collection('externalEntityLinks')
            .where('workspaceId', '==', input.workspaceId)
            .where('entityType', '==', input.side)
            .where('internalId', '==', input.mergeId),
        )).docs
      : [];

    // LB-28: the portal link's code has its own row, named by the customer it opens
    const isCustomer = side.party === 'customers';
    const dupLink = isCustomer ? (await t.get(linkRowRef(db, 'customer', input.mergeId))).data() : undefined;
    const keepLink = isCustomer ? (await t.get(linkRowRef(db, 'customer', input.keepId))).data() : undefined;

    const now = new Date().toISOString();
    const note: ContactNote = { id: `merge-${input.mergeId}`, text: `Merged with "${String(dup.name || input.mergeId)}"`, at: now, ...(input.email ? { by: input.email } : {}) };
    const moved: Record<string, number> = {};
    for (const { collection, id, data } of updates.values()) {
      t.set(db.collection(collection).doc(id), { ...data, updatedAt: now });
      moved[collection] = (moved[collection] || 0) + 1;
    }
    if (Object.keys(settings).length) t.update(db.collection('workspaces').doc(input.workspaceId), { ...settings, updatedAt: now });
    for (const linkDoc of externalLinkDocs) {
      const linkData = linkDoc.data();
      if (linkData && linkData.workspaceId === input.workspaceId && linkData.entityType === input.side && linkData.internalId === input.mergeId) {
        t.set(db.collection('externalEntityLinks').doc(linkDoc.id), {
          ...linkData,
          internalId: input.keepId,
          updatedAt: now,
        });
        moved.externalEntityLinks = (moved.externalEntityLinks || 0) + 1;
      }
    }
    // Delete the duplicate before updating the kept record so a carried-over
    // unique value (e.g. customers.linkedVendorId) never collides with itself.
    t.delete(dupRef);
    // as before, the kept customer's own link wins; with none, the duplicate's sent link goes on working, same scope
    const movedLink: DocumentData = {};
    if (isCustomer) {
      const code = codeFrom('customer', dupLink, dup);
      t.delete(linkRowRef(db, 'customer', input.mergeId));
      if (code && !codeFrom('customer', keepLink, keep)) {
        const worldId = portalWorldFrom(dupLink, dup);
        t.set(linkRowRef(db, 'customer', input.keepId), { workspaceId: input.workspaceId, kind: 'customer', recordId: input.keepId, code, createdAt: now, ...(worldId ? { worldId } : {}) });
        Object.assign(movedLink, { portalToken: null, portalTokenAt: dup.portalTokenAt || now, portalWorldId: worldId ?? null });
      }
    }
    t.update(keepRef, { ...mergedPartyFields(keep, contactInPlace(dup, input.side, input.mergeId, { id: input.keepId, name: keepName }), note), ...movedLink, updatedAt: now });
    await writeServerAuditLog({
      workspaceId: input.workspaceId, uid: input.uid, email: input.email,
      action: `${input.side.toUpperCase()}_MERGED`, entityType: side.party, entityId: input.keepId,
      details: { description: `Merged ${side.label} "${String(dup.name || input.mergeId)}" into "${keepName}"`, mergedId: input.mergeId, moved },
      severity: 'info',
    }, { db, tx: t });
    return { kept: input.keepId, removed: input.mergeId, moved };
  });
}

export interface DeleteInput { workspaceId: string; uid: string; email?: string; side: PartySide; id: string; checkOnly?: boolean }

/** "2 invoices and 1 payment" from counts per collection. */
export function describeUsage(used: Record<string, number>): string {
  const parts = Object.entries(used).filter(([, n]) => n > 0)
    .map(([c, n]) => `${n} ${NOUNS[c] || c}${n === 1 ? '' : (NOUNS[c] || c).endsWith('y') ? '' : 's'}`.replace(/(ledger|time) entrys?$/, n === 1 ? '$1 entry' : '$1 entries'));
  return parts.length <= 1 ? parts.join('') : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
}

/**
 * Delete a customer or vendor from the list (I-22): only when nothing refers to it (documents,
 * payments, ledger entries, schedules), checked in the database, not in what a screen has loaded.
 * A contact in use is archived instead, so its records keep their name. Writers only; audited.
 */
export async function deleteContact(db: Firestore, input: DeleteInput, outerTx?: Transaction): Promise<void> {
  const side = SIDES[input.side];
  await inOneSaving(db, outerTx, async t => {
    const workspace = await workspaceIn(db, t, input.workspaceId);
    if (!workspace) throw new ContactMergeError(404, 'Workspace not found');
    if (!WRITER_ROLES.includes(workspaceRole(workspace, input.uid))) throw new ContactMergeError(403, 'Viewers cannot delete contacts');
    const ref = db.collection(side.party).doc(input.id);
    const party = (await t.get(ref)).data();
    if (!party || party.workspaceId !== input.workspaceId) throw new ContactMergeError(404, `${side.label[0].toUpperCase()}${side.label.slice(1)} not found`);
    const used: Record<string, Set<string>> = {};
    for (const r of side.refs) {
      if (r.loose) continue;
      const snap = await t.get(db.collection(r.collection).where('workspaceId', '==', input.workspaceId).where(r.path.join('.'), '==', input.id));
      for (const d of snap.docs) (used[r.collection] ||= new Set()).add(d.id);
    }
    if (side.party === 'vendors') {
      // Journal expense lines name a vendor inside the lines array; deleting it would leave an entry that cannot be reversed.
      const ledger = await t.get(db.collection('transactions').where('workspaceId', '==', input.workspaceId));
      for (const d of ledger.docs) {
        const lines = Array.isArray(d.data().lines) ? d.data().lines as Array<Record<string, unknown>> : [];
        if (lines.some(line => line && typeof line === 'object' && line.vendorId === input.id)) (used.transactions ||= new Set()).add(d.id);
      }
    }
    const schedules = await t.get(db.collection('recurring').where('workspaceId', '==', input.workspaceId));
    for (const d of schedules.docs) {
      if (side.recurring.some(path => readPath(d.data(), path) === input.id)) (used.recurring ||= new Set()).add(d.id);
    }
    const counts = Object.fromEntries(Object.entries(used).map(([c, ids]) => [c, ids.size]));
    if (Object.keys(counts).length) {
      throw new ContactMergeError(409, `"${String(party.name || input.id)}" is used by ${describeUsage(counts)}: archive it instead (those records keep it)`);
    }
    // checkOnly: the same checks without deleting, so the screen can offer Undo before it deletes
    if (input.checkOnly) return;
    const rules = await t.get(db.collection('autoRules').where('workspaceId', '==', input.workspaceId));
    const now = new Date().toISOString();
    for (const doc of rules.docs) {
      const rule = doc.data() as { action?: Record<string, unknown> };
      if (rule.action?.contactId !== input.id) continue;
      const action = { ...(rule.action || {}) };
      delete action.contactId;
      t.update(db.collection('autoRules').doc(doc.id), { action, isActive: false, recordAlone: null, updatedAt: now });
    }
    t.delete(ref);
    if (side.party === 'customers') t.delete(linkRowRef(db, 'customer', input.id));
    await writeServerAuditLog({
      workspaceId: input.workspaceId, uid: input.uid, email: input.email,
      action: `${input.side.toUpperCase()}_DELETED`, entityType: side.party, entityId: input.id,
      details: { description: `Deleted ${side.label} "${String(party.name || input.id)}"` },
      severity: 'info',
    }, { db, tx: t });
  });
}

import { namedElsewhere } from './namedRows';
import { REFERENCES, SCHEDULED } from './contactReferences';
import { workspaceIn } from '../db/oneSaving';
import crypto from 'crypto';
import { withPersonOrigin } from '../utils/entryOriginContext';
import { BOOK_CURRENCY_MISSING, bookCurrencyFrom } from '../../lib/bookCurrency';
import { ledgerCreate } from './ledgerDoor';
import { FieldValue } from '../db/firestore';
import type { DocumentData, Firestore, QueryDocumentSnapshot, Transaction } from '../db/firestore';
import { TransactionValidator } from '../../kernel/validation/TransactionValidator';
import { resolveAccountRole } from '../../lib/accountUtils';
import { IMPORT_DEFINITIONS, MAX_IMPORT_ROWS, contactMatchKeys, identityKeys, openingStockCents, prepareImport } from '../../lib/recordImport';
import type { ContactMatchField, ImportIssue, ImportKind, ImportRow, ImportValue, PreparedRecord } from '../../lib/recordImport';
import type { ChartAccount } from '../../types';
import { dateInSaneRangeProblem, singleCurrencyBooksProblem } from '../../areas/accounting/domain/inputChecks';
import { writeServerAuditLog } from './auditLogService';
import { stockMovesReady, writeStockMoves } from './stockMoveService';
import { externalEntityLinkDocId, type ExternalEntityKey } from '../integrations/externalLinks';
import {
  deleteExternalEntityLinksByDocIdsInTx,
  mapImportKindToExternalEntityType,
  normalizeImporterProvider,
  rawImportRowForPreparedRow,
  readExistingExternalLinksInTx,
  resolveImportRowExternalId,
  writeExternalEntityLinkInTx,
} from '../integrations/importerLinks';

/**
 * Bulk import of customers, vendors, items or accounts (K-01), all rows in one database
 * transaction: every row is checked again here (src/lib/recordImport.ts); one bad row means
 * nothing is saved. Records that already exist (same name / SKU / code) are skipped and listed.
 * Items with a quantity and a cost also get one opening-stock ledger entry (DR Inventory,
 * CR Opening Balance Equity), so stock and the books agree. Every record carries the import's
 * batch id, so the import can be undone (records nothing uses yet are removed).
 */

/** The books' currency, or a refusal: an import posts entries into them, so there is no dollar default. */
function bookCurrency(workspace: Record<string, unknown> | undefined): string {
  const code = bookCurrencyFrom(workspace);
  if (!code) throw new ImportError(409, BOOK_CURRENCY_MISSING);
  return code;
}

export class ImportError extends Error {
  readonly details: ImportIssue[];
  constructor(readonly status: number, message: string, readonly issues: ImportIssue[] = []) {
    super(message);
    this.name = 'ImportError';
    this.details = issues;
  }
}

export interface ImportRecordsInput {
  workspaceId: string;
  uid: string;
  email?: string;
  kind: ImportKind;
  rows: ImportRow[];
  /** Date of the opening-stock entry (items with quantities), YYYY-MM-DD. */
  openingDate?: string;
  /** Check only: report what would be imported, save nothing. */
  dryRun?: boolean;
  /** Optional external source provider & connection for canonical `externalEntityLinks` deduplication (`#1073 §3 INT-1`). */
  provider?: string;
  connectionId?: string;
  /**
   * J-3: for a customer or vendor row that matches an existing one (same name, email or tax number), what to
   * do, by the row's number in the file: skip it (the default for any row not listed), update the existing
   * record with the row's values, or add it anyway as a second record.
   */
  duplicates?: Record<string, DuplicateChoice>;
}

/** J-3: skip / update / add anyway */
export type DuplicateChoice = 'skip' | 'update' | 'create';

/** J-3: an incoming row that is already there, and what was done with it. */
export interface ImportMatch {
  row: number;
  label: string;
  /** the existing records it matches (more than one: it cannot be an update) */
  existing: Array<{ id: string; name: string }>;
  /** what they have in common */
  on: ContactMatchField[];
  choice: DuplicateChoice;
}

/** J-3: what an update replaced on an existing record, kept on it so undo can put it back. */
interface ImportUpdateRecord { batchId: string; at: string; uid: string; previous: Record<string, unknown>; written: Record<string, ImportValue> }
/**
 * J-3: one undo record per import that updated the contact, oldest first, so a later import does not erase an
 * earlier one's undo; `importUpdateBatchIds` holds the same batch ids for the undo query (array-contains).
 */
const IMPORT_UPDATES = 'importUpdates';
const IMPORT_UPDATE_BATCH_IDS = 'importUpdateBatchIds';
const importUpdatesOf = (data: Record<string, unknown>): ImportUpdateRecord[] =>
  Array.isArray(data[IMPORT_UPDATES]) ? (data[IMPORT_UPDATES] as ImportUpdateRecord[]) : [];

const CONTACT_KINDS: ReadonlySet<ImportKind> = new Set(['customers', 'vendors']);
const sameValue = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

const OPENING_STOCK_TYPE = 'opening-stock-import';
const OPENING_STOCK_UNDO_TYPE = 'opening-stock-import-undo';

const isOpeningEquity = (a: ChartAccount) => resolveAccountRole(a) === 'equity' && /opening balance/i.test(a.name || '');
const active = (a: ChartAccount) => !a.isArchived && !a.archived && a.isActive !== false;

async function postingPeriodError<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (/Period Locked/i.test(message)) throw new ImportError(409, 'That date is in a locked period. Choose a date after the lock date.');
    throw err;
  }
}

/** What an import's write needs: the checked rows and the definition of the kind of record. */
export interface PreparedImport {
  definition: (typeof IMPORT_DEFINITIONS)[ImportKind];
  prepared: ReturnType<typeof prepareImport>;
}

/**
 * The checks and the reading an import needs, read-only, before its transaction: every row is
 * checked again here (src/lib/recordImport.ts) and one bad row means nothing is saved. The command
 * runner then holds the write, and its audit line, in its own transaction.
 */
export async function prepareImportRecords(db: Firestore, input: ImportRecordsInput): Promise<PreparedImport> {
  const definition = IMPORT_DEFINITIONS[input.kind];
  if (!definition) throw new ImportError(400, 'Unknown kind of record');
  if (!Array.isArray(input.rows) || input.rows.length === 0) throw new ImportError(400, 'The file has no rows to import');
  if (input.rows.length > MAX_IMPORT_ROWS) throw new ImportError(400, `At most ${MAX_IMPORT_ROWS} rows per import; split the file`);

  const workspace = (await db.collection('workspaces').doc(input.workspaceId).get()).data() as Record<string, unknown> | undefined;
  // only items carry money, read in the decimals of the books' currency
  const currency = input.kind === 'items' ? bookCurrency(workspace) : undefined;
  const prepared = prepareImport(input.kind, input.rows, 2, currency);
  // F-22: check each valid row's currency against the books (single-currency books refuse a foreign currency) and
  // collect every bad row before anything is written, so the whole file can be fixed at once.
  for (const record of prepared.records) {
    const rowCurrency = typeof record.data.currency === 'string' ? record.data.currency : '';
    const mismatch = rowCurrency ? singleCurrencyBooksProblem(workspace, rowCurrency, undefined, { field: 'Currency' }) : null;
    if (mismatch) prepared.errors.push({ row: record.row, field: 'currency', message: mismatch });
  }
  const hasStock = input.kind === 'items' && openingStockCents(prepared.records) > 0;
  if (hasStock) {
    const openingProblem = !input.openingDate
      ? 'Choose the date of the opening stock'
      : dateInSaneRangeProblem('openingDate', input.openingDate);
    if (openingProblem) {
      const row = prepared.records[0]?.row ?? 2;
      prepared.errors.push({ row, field: 'openingDate', message: openingProblem });
    }
  }
  if (prepared.errors.length > 0 && !input.dryRun) {
    const count = new Set(prepared.errors.map(e => e.row)).size;
    const why = prepared.errors.map(error => `Row ${error.row}: ${error.message}`).join('; ');
    throw new ImportError(400, `${count} row(s) have problems; nothing was imported. ${why}`, prepared.errors);
  }

  // J-3: choices only for customers and vendors, and only for rows that are in the file
  const choices = Object.keys(input.duplicates || {});
  if (choices.length > 0) {
    if (!CONTACT_KINDS.has(input.kind)) throw new ImportError(400, 'Skip, update or add anyway is only for customers and vendors');
    const unknown = choices.filter(row => !/^\d+$/.test(row) || Number(row) < 2 || Number(row) > input.rows.length + 1);
    if (unknown.length > 0) throw new ImportError(400, `Row ${unknown[0]} is not in the file`);
  }

  if (input.kind === 'items') await stockMovesReady(db);
  return { definition, prepared };
}

export async function importRecords(db: Firestore, input: ImportRecordsInput) {
  const prepared = await prepareImportRecords(db, input);
  return db.runTransaction(t => importRecordsInTransaction(db, t, input, prepared));
}

export async function importRecordsInTransaction(db: Firestore, t: Transaction, input: ImportRecordsInput, prepped: PreparedImport) {
  const { definition, prepared } = prepped;
  const workspace = await workspaceIn(db, t, input.workspaceId);
  if (!workspace) throw new ImportError(404, 'Workspace not found');

  const existing = (await t.get(db.collection(definition.collection).where('workspaceId', '==', input.workspaceId))).docs;
  const taken = new Set(existing.flatMap(d => identityKeys(input.kind, d.data())));
  // J-3: customers and vendors are also "already there" by email or tax number; read inside this transaction,
  // so two imports at once cannot both decide a row is new
  const contacts = CONTACT_KINDS.has(input.kind);
  const byKey = new Map<string, QueryDocumentSnapshot[]>();
  if (contacts) {
    for (const d of existing) {
      for (const { key } of contactMatchKeys(d.data())) byKey.set(key, [...(byKey.get(key) || []), d]);
    }
  }
  const matchOf = (record: PreparedRecord) => {
    const docs = new Map<string, QueryDocumentSnapshot>();
    const on: ContactMatchField[] = [];
    for (const { field, key } of contactMatchKeys(record.data)) {
      const hits = byKey.get(key) || [];
      if (hits.length > 0 && !on.includes(field)) on.push(field);
      hits.forEach(d => docs.set(d.id, d));
    }
    return { docs: [...docs.values()], on };
  };

  // #1073 §3 (INT-1): check canonical `externalEntityLinks` so re-imports never duplicate records even if renamed in LedgerFlow.
  const provider = normalizeImporterProvider(input.provider);
  const connectionId = input.connectionId?.trim() || 'spreadsheet_import';
  const entityType = mapImportKindToExternalEntityType(input.kind);
  const externalKeyByRow = new Map<number, ExternalEntityKey>();
  for (const r of prepared.records) {
    const rawRow = rawImportRowForPreparedRow(input.rows, r.row) as Record<string, unknown> | undefined;
    const explicitExtId = resolveImportRowExternalId(rawRow);
    const fallbackExtId = input.provider ? r.keys[0] : null;
    const externalId = explicitExtId ?? fallbackExtId;
    if (externalId) {
      externalKeyByRow.set(r.row, {
        workspaceId: input.workspaceId,
        provider,
        connectionId,
        entityType,
        externalId,
      });
    }
  }
  const existingExternalLinks = await readExistingExternalLinksInTx(db, t, [...externalKeyByRow.values()]);
  // a link whose record has since been deleted no longer blocks the row: it is imported again and the link rewritten
  const linked = [...existingExternalLinks.entries()];
  if (linked.length) {
    const records = await t.getAll(...linked.map(([, link]) => db.collection(definition.collection).doc(String(link.internalId))));
    records.forEach((snap, i) => {
      if (snap.data()?.workspaceId !== input.workspaceId) existingExternalLinks.delete(linked[i][0]);
    });
  }
  const seenExternalDocIdsInBatch = new Set<string>();

  const skipped: ImportIssue[] = [];
  const matches: ImportMatch[] = [];
  const toUpdate: Array<{ record: PreparedRecord; doc: QueryDocumentSnapshot; changes: Record<string, ImportValue> }> = [];
  const updating = new Map<string, number>();
  const toCreate = prepared.records.filter(r => {
    if (contacts) {
      const match = matchOf(r);
      if (match.docs.length > 0) {
        const choice = input.duplicates?.[String(r.row)] || 'skip';
        const existingNames = match.docs.map(d => ({ id: d.id, name: String(d.data()?.name ?? '') }));
        matches.push({ row: r.row, label: r.label, existing: existingNames, on: match.on, choice });
        if (choice === 'skip') {
          skipped.push({ row: r.row, message: match.on.includes('name') ? `${r.label} already exists` : `${r.label} matches ${existingNames[0].name} (same ${match.on.map(f => (f === 'taxId' ? 'tax number' : f)).join(' and ')})` });
          return false;
        }
        if (choice === 'update') {
          if (match.docs.length > 1) {
            throw new ImportError(400, `Row ${r.row} (${r.label}) matches ${match.docs.length} existing ${definition.label.toLowerCase()}: ${existingNames.map(e => e.name).join(', ')}. Choose skip or add anyway for it`, [{ row: r.row, message: 'Matches more than one existing record' }]);
          }
          const [doc] = match.docs;
          const other = updating.get(doc.id);
          if (other !== undefined) {
            throw new ImportError(400, `Rows ${other} and ${r.row} would both update ${existingNames[0].name}. Choose update for one of them`, [{ row: r.row, message: `Updates the same record as row ${other}` }]);
          }
          updating.set(doc.id, r.row);
          toUpdate.push({ record: r, doc, changes: importedChanges(definition, rawImportRowForPreparedRow(input.rows, r.row) || {}, r, doc.data()) });
          return false;
        }
        // 'create': add it anyway, as a second record (still never twice from the same source, below)
      }
    } else if (r.keys.some(k => taken.has(k))) {
      skipped.push({ row: r.row, message: `${r.label} already exists` });
      return false;
    }
    const extKey = externalKeyByRow.get(r.row);
    if (extKey) {
      const extDocId = externalEntityLinkDocId(extKey);
      if (existingExternalLinks.has(extDocId) || seenExternalDocIdsInBatch.has(extDocId)) {
        skipped.push({ row: r.row, message: `${r.label} already linked (${extKey.externalId})` });
        return false;
      }
      seenExternalDocIdsInBatch.add(extDocId);
    }
    return true;
  });

  const batchId = `imp_${crypto.randomBytes(8).toString('hex')}`;
  const itemRefs = toCreate.map(() => db.collection(definition.collection).doc());
  const stockValues = input.kind === 'items'
    ? toCreate.map((r, i) => ({ itemId: itemRefs[i].id, valueCents: (Number(r.data.quantityAtHand) || 0) * (Number(r.data.unitCostCents) || 0) }))
        .filter(v => v.valueCents > 0)
    : [];
  const stockCents = stockValues.reduce((sum, v) => sum + v.valueCents, 0);
  if (!Number.isSafeInteger(stockCents)) throw new ImportError(400, 'The opening stock value is too large');

  let openingTx: DocumentData | null = null;
  if (stockCents > 0) {
    const accounts = (await t.get(db.collection('chartAccounts').where('workspaceId', '==', input.workspaceId))).docs
      .map(d => ({ ...d.data(), id: d.id }) as ChartAccount).filter(active);
    const inventory = accounts.find(a => resolveAccountRole(a) === 'inventory');
    const equity = accounts.find(isOpeningEquity);
    if (!inventory || !equity) {
      throw new ImportError(400, `To record the opening stock, add ${!inventory ? 'an Inventory account' : ''}${!inventory && !equity ? ' and ' : ''}${!equity ? 'an Opening Balance Equity account' : ''} to the chart of accounts, or import the items without quantities`);
    }
    const description = `Opening stock: ${stockValues.length} imported item${stockValues.length === 1 ? '' : 's'}`;
    if (!input.dryRun) {
      openingTx = await postingPeriodError(() => TransactionValidator.validateAndPrepare({
        id: db.collection('transactions').doc().id,
        workspaceId: input.workspaceId,
        uid: input.uid,
        date: input.openingDate,
        description,
        totalAmountCents: stockCents,
        currency: bookCurrency(workspace),
        exchangeRate: 1,
        status: 'completed',
        type: 'actual',
        metadata: { type: OPENING_STOCK_TYPE, importBatchId: batchId, items: stockValues },
        lines: [
          { accountId: inventory.id, accountName: inventory.name, amountCents: stockCents, description },
          { accountId: equity.id, accountName: equity.name, amountCents: -stockCents, description },
        ],
      }, { workspaceId: input.workspaceId, user: { uid: input.uid }, wsData: workspace }, undefined, t));
    }
  }

  // an update that changes nothing is reported as already up to date, not written
  const updates = toUpdate.filter(u => Object.keys(u.changes).length > 0);
  for (const u of toUpdate) if (Object.keys(u.changes).length === 0) skipped.push({ row: u.record.row, message: `${u.record.label} is already up to date` });
  const summary = {
    kind: input.kind, created: toCreate.length, skipped, errors: prepared.errors, openingStockCents: stockCents,
    updated: updates.length, matches,
  };
  if (input.dryRun) return { ...summary, dryRun: true as const, batchId: null, openingTransactionId: null };

  const now = new Date().toISOString();
  toCreate.forEach((record, i) => {
    const extra = input.kind === 'accounts' ? { balanceCents: 0, isArchived: false } : {};
    const extKey = externalKeyByRow.get(record.row);
    const extDocId = extKey ? externalEntityLinkDocId(extKey) : undefined;
    t.create(itemRefs[i], {
      ...record.data,
      ...extra,
      ...(extDocId ? { externalLinkId: extDocId } : {}),
      id: itemRefs[i].id,
      uid: input.uid,
      workspaceId: input.workspaceId,
      importBatchId: batchId,
      createdAt: now,
      updatedAt: now,
    });
    if (extKey) {
      writeExternalEntityLinkInTx(db, t, {
        ...extKey,
        internalId: itemRefs[i].id,
        payloadForHash: record.data,
        nowIso: now,
      });
    }
  });
  // J-3: only the fields the row supplies, never the name; what they replaced is kept for undo
  for (const u of updates) {
    const stored = u.doc.data() || {};
    const previous = Object.fromEntries(Object.keys(u.changes).map(k => [k, stored[k] ?? null]));
    const record: ImportUpdateRecord = { batchId, at: now, uid: input.uid, previous, written: u.changes };
    const history = [...importUpdatesOf(stored), record];
    t.update(u.doc.ref, { ...u.changes, [IMPORT_UPDATES]: history, [IMPORT_UPDATE_BATCH_IDS]: history.map(h => h.batchId), updatedAt: now });
  }
  if (openingTx) {
    withPersonOrigin({ via: 'import', from: { kind: 'import', id: batchId } }, () => ledgerCreate(t, db.collection('transactions').doc(String(openingTx.id)), { ...openingTx, createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() }));
  }
  // W-02: each imported item's opening quantity starts its stock history
  if (input.kind === 'items') {
    writeStockMoves(db, t, toCreate.flatMap((record, i) => {
      const quantity = Number(record.data.quantityAtHand) || 0;
      if (quantity === 0) return [];
      const unitCostCents = Number(record.data.unitCostCents) || 0;
      return [{
        workspaceId: input.workspaceId, itemId: itemRefs[i].id, itemName: String(record.data.name || ''), date: input.openingDate || now.slice(0, 10),
        kind: 'opening' as const, quantity, quantityBefore: 0, quantityAfter: quantity, unitCostCents, valueCents: Math.round(quantity * unitCostCents),
        transactionId: openingTx ? String(openingTx.id) : null, documentType: 'import' as const, documentId: batchId, uid: input.uid,
      }];
    }));
  }
  await writeServerAuditLog({
    workspaceId: input.workspaceId,
    uid: input.uid,
    email: input.email,
    action: 'records_imported',
    entityType: input.kind,
    entityId: batchId,
    details: {
      description: `Imported ${toCreate.length} ${definition.label.toLowerCase()} from a spreadsheet${updates.length ? `, updated ${updates.length}` : ''}${skipped.length ? ` (${skipped.length} already existed)` : ''}`,
      batchId,
      kind: input.kind,
      created: toCreate.length,
      skipped: skipped.length,
      ...(updates.length ? { updated: updates.length, updatedIds: updates.map(u => u.doc.id) } : {}),
    },
  }, { db, tx: t });
  return { ...summary, dryRun: false as const, batchId, openingTransactionId: openingTx ? String(openingTx.id) : null };
}

/**
 * J-3: the changes an update makes to an existing record: each field the row actually has a value for (not the
 * defaults an import fills in for new records, such as status), except the name, where it differs from what is
 * stored.
 */
function importedChanges(definition: PreparedImport['definition'], raw: ImportRow, record: PreparedRecord, current: DocumentData): Record<string, ImportValue> {
  const changes: Record<string, ImportValue> = {};
  for (const field of definition.fields) {
    if (field.key === 'name') continue;
    const supplied = typeof raw[field.key] === 'string' && raw[field.key].trim() !== '';
    const value = record.data[field.key];
    if (supplied && value !== undefined && !sameValue(current[field.key], value)) changes[field.key] = value;
  }
  return changes;
}

// ----- undo -----

/** Where each kind of record can be used; an imported record that is used is kept on undo. */
async function usedIds(db: Firestore, t: Transaction, workspaceId: string, kind: ImportKind, ids: string[], historyKept: boolean): Promise<Set<string>> {
  const used = new Set<string>();
  const inWorkspace = (collection: string) => db.collection(collection).where('workspaceId', '==', workspaceId);
  const byField = async (collection: string, field: string) => {
    for (let i = 0; i < ids.length; i += 200) {
      const snap = await t.get(inWorkspace(collection).where(field, 'in', ids.slice(i, i + 200)));
      snap.docs.forEach(d => used.add(String(d.get(field))));
    }
  };
  // Lines are arrays of objects: { accountId } / { itemId } matches a line that has that value.
  const byLine = async (collection: string, arrayField: string, key: string) => {
    for (let i = 0; i < ids.length; i += 200) {
      const snap = await t.get(inWorkspace(collection).where(arrayField, 'array-contains-any', ids.slice(i, i + 200).map(id => ({ [key]: id }))));
      const wanted = new Set(ids);
      snap.docs.forEach(d => {
        const lines = d.get(arrayField);
        if (Array.isArray(lines)) lines.forEach((l: Record<string, unknown>) => { if (wanted.has(String(l?.[key]))) used.add(String(l[key])); });
      });
    }
  };

  if (kind === 'customers' || kind === 'vendors') {
    const side = kind === 'customers' ? 'customer' : 'vendor';
    for (const r of REFERENCES[side]) if (!r.loose) await byField(r.collection, r.path.join('.'));
    for (const path of SCHEDULED[side]) await byField('recurring', path.join('.'));
  } else if (kind === 'items') {
    // invoices keep their lines under `items` (checking only `lines` let an item already sold be removed)
    await byLine('invoices', 'items', 'itemId');
    await byLine('invoices', 'lines', 'itemId');
    await byLine('estimates', 'lines', 'itemId');
    await byField('transactions', 'metadata.inventoryItemId');
    // W-02: a stock move other than the import's own opening stock (a sale, an adjustment, a count) means in use
    for (let i = 0; historyKept && i < ids.length; i += 200) {
      const snap = await t.get(inWorkspace('stockMoves').where('itemId', 'in', ids.slice(i, i + 200)));
      snap.docs.forEach(d => { if (d.get('documentType') !== 'import') used.add(String(d.get('itemId'))); });
    }
  } else {
    await byLine('transactions', 'lines', 'accountId');
    await byLine('bills', 'splits', 'accountId');
    await byLine('invoices', 'lines', 'accountId');
    await byField('payments', 'depositAccountId');
  }
  // drafts, orders, rules, schedules, other records and settings; entries and stock moves are looked at above, where the import's own do not count
  if (kind === 'items' || kind === 'accounts') (await namedElsewhere(db, t, workspaceId, ids, ['transactions', 'stockMoves'])).forEach(id => used.add(id));
  return used;
}

export type UndoImportInput = { workspaceId: string; uid: string; email?: string; batchId: string; allowAccounts: boolean };

/** What an undo needs before its transaction (read-only): the batch id's shape and a ready stock store. */
export async function prepareUndoImport(db: Firestore, input: UndoImportInput): Promise<void> {
  if (!/^imp_[0-9a-f]{16}$/.test(input.batchId)) throw new ImportError(400, 'Unknown import');
  await stockMovesReady(db);
}

export async function undoImport(db: Firestore, input: UndoImportInput) {
  await prepareUndoImport(db, input);
  return db.runTransaction(t => undoImportInTransaction(db, t, input));
}

export async function undoImportInTransaction(db: Firestore, t: Transaction, input: UndoImportInput) {
  const historyKept = await stockMovesReady(db);
  {
    const workspace = await workspaceIn(db, t, input.workspaceId);
    if (!workspace) throw new ImportError(404, 'Workspace not found');

    let kind: ImportKind | null = null;
    let docs: QueryDocumentSnapshot[] = [];
    // J-3: existing customers or vendors this import updated (they keep their own importBatchId)
    let updatedDocs: QueryDocumentSnapshot[] = [];
    for (const def of Object.values(IMPORT_DEFINITIONS)) {
      const snap = await t.get(db.collection(def.collection).where('workspaceId', '==', input.workspaceId).where('importBatchId', '==', input.batchId));
      const updatedSnap = CONTACT_KINDS.has(def.id)
        ? await t.get(db.collection(def.collection).where('workspaceId', '==', input.workspaceId).where(IMPORT_UPDATE_BATCH_IDS, 'array-contains', input.batchId))
        : null;
      if (!snap.empty || (updatedSnap && !updatedSnap.empty)) {
        kind = def.id;
        docs = snap.docs;
        updatedDocs = updatedSnap?.docs || [];
        break;
      }
    }
    if (!kind || (docs.length === 0 && updatedDocs.length === 0)) throw new ImportError(404, 'Nothing is left from this import');
    if (kind === 'accounts' && !input.allowAccounts) throw new ImportError(403, 'Only owners and accountants can change the chart of accounts');

    const used = await usedIds(db, t, input.workspaceId, kind, docs.map(d => d.id), historyKept);
    const readField = (doc: QueryDocumentSnapshot, field: string) =>
      typeof (doc as { get?: unknown }).get === 'function'
        ? doc.get(field)
        : (doc.data() as Record<string, unknown> | undefined)?.[field];
    const removable = docs.filter(d => !used.has(d.id) && readField(d, 'isSystem') !== true);
    const kept = docs.filter(d => !removable.includes(d)).map(d => String(readField(d, 'name') || d.id));

    // Items: take the removed items' opening stock back out of the books (a reversing entry).
    let reversal: DocumentData | null = null;
    if (kind === 'items' && removable.length > 0) {
      const opening = (await t.get(db.collection('transactions').where('workspaceId', '==', input.workspaceId).where('metadata.importBatchId', '==', input.batchId).limit(1))).docs[0];
      const values: Array<{ itemId: string; valueCents: number }> = opening?.get('metadata.items') || [];
      const removedIds = new Set(removable.map(d => d.id));
      const cents = values.filter(v => removedIds.has(v.itemId)).reduce((sum, v) => sum + (Number(v.valueCents) || 0), 0);
      if (opening && cents > 0) {
        const lines = (opening.get('lines') as Array<{ accountId: string; accountName?: string; amountCents: number }>) || [];
        const description = `Undo import: opening stock of ${removable.length} item${removable.length === 1 ? '' : 's'}`;
        reversal = await postingPeriodError(() => TransactionValidator.validateAndPrepare({
          id: db.collection('transactions').doc().id,
          workspaceId: input.workspaceId,
          uid: input.uid,
          date: opening.get('date'),
          description,
          totalAmountCents: cents,
          currency: bookCurrency({ ...workspace, currency: String(opening.get('currency') || workspace.currency || '') }),
          exchangeRate: 1,
          status: 'completed',
          type: 'actual',
          metadata: { type: OPENING_STOCK_UNDO_TYPE, reversesTxId: opening.id, importBatchId: input.batchId },
          lines: lines.map(l => ({ accountId: l.accountId, accountName: l.accountName, amountCents: l.amountCents > 0 ? -cents : cents, description })),
        }, { workspaceId: input.workspaceId, user: { uid: input.uid }, wsData: workspace }, undefined, t));
      }
    }

    // W-02: the removed items' history (only their imported opening stock, or they would be in use)
    const removedHistory = kind === 'items' && historyKept && removable.length > 0
      ? (await Promise.all(Array.from({ length: Math.ceil(removable.length / 200) }, (_, n) => t.get(db.collection('stockMoves')
          .where('workspaceId', '==', input.workspaceId).where('itemId', 'in', removable.slice(n * 200, n * 200 + 200).map(d => d.id)))))).flatMap(s => s.docs)
      : [];

    const removedExternalLinkDocIds = removable
      .map(d => (d.data() as Record<string, unknown> | undefined)?.externalLinkId)
      .filter((v): v is string => typeof v === 'string' && v.length > 0);
    removable.forEach(d => t.delete(d.ref));
    deleteExternalEntityLinksByDocIdsInTx(db, t, removedExternalLinkDocIds);
    // J-3: an updated record gets back what the import replaced — field by field, and only where the field still
    // holds what the import wrote (a change made since then is kept, and named)
    const restoredNames: string[] = [];
    const changedSince: string[] = [];
    for (const d of updatedDocs) {
      const data = d.data() || {};
      const history = importUpdatesOf(data);
      const at = history.findIndex(h => h.batchId === input.batchId);
      if (at < 0) continue;
      const record = history[at];
      // a field a later import (or a person) changed since holds something else now, so it is kept below
      const restore: Record<string, unknown> = {};
      const rebased = new Map<number, Record<string, unknown>>();
      let kept = false;
      for (const [field, written] of Object.entries(record.written || {})) {
        // a later import that also wrote this field owns it now: this undo leaves the field alone. When that
        // import replaced exactly what this one wrote, it gets this one's "before" value, so undoing it later
        // puts back the value from before both; when a person had changed the field in between, the later
        // import keeps that edit as its "before" value (Codex review of #1214)
        const later = history.findIndex((h, i) => i > at && Object.hasOwn(h.written || {}, field));
        if (later >= 0) {
          const laterPrevious = rebased.get(later) ?? history[later].previous ?? {};
          if (sameValue(laterPrevious[field], written)) rebased.set(later, { ...laterPrevious, [field]: record.previous?.[field] ?? null });
          kept = true;
          continue;
        }
        if (!sameValue(data[field], written)) { kept = true; continue; }
        const before = record.previous?.[field];
        restore[field] = before === null || before === undefined ? FieldValue.delete() : before;
      }
      // the other imports that updated this contact stay undoable
      const rest = history.flatMap((h, i) => (i === at ? [] : [rebased.has(i) ? { ...h, previous: rebased.get(i)! } : h]));
      t.update(d.ref, {
        ...restore,
        [IMPORT_UPDATES]: rest.length ? rest : FieldValue.delete(),
        [IMPORT_UPDATE_BATCH_IDS]: rest.length ? rest.map(h => h.batchId) : FieldValue.delete(),
        updatedAt: new Date().toISOString(),
      });
      restoredNames.push(String(data.name || d.id));
      if (kept) changedSince.push(String(data.name || d.id));
    }
    removedHistory.forEach(d => t.delete(d.ref));
    if (reversal) ledgerCreate(t, db.collection('transactions').doc(String(reversal.id)), { ...reversal, createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() });
    const label = IMPORT_DEFINITIONS[kind].label.toLowerCase();
    await writeServerAuditLog({
      workspaceId: input.workspaceId,
      uid: input.uid,
      email: input.email,
      action: 'records_import_undone',
      entityType: kind,
      entityId: input.batchId,
      details: {
        description: `Undid an import: removed ${removable.length} ${label}${kept.length ? `, kept ${kept.length} already in use` : ''}${restoredNames.length ? `, put back ${restoredNames.length} updated` : ''}`,
        batchId: input.batchId,
        removed: removable.length,
        kept: kept.length,
        ...(restoredNames.length ? { restored: restoredNames.length, changedSince: changedSince.length } : {}),
      },
    }, { db, tx: t });
    return { kind, removed: removable.length, kept, restored: restoredNames.length, changedSince, reversalTransactionId: reversal ? String(reversal.id) : null };
  }
}

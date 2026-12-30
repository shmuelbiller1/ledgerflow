import { todayIn } from './assistantFacts';
import { trimmedNonempty, integer, id200, z } from '../../lib/validation';
import { evaluateAmountExpression } from '../../lib/amountExpression';
import { currencyDigits, minorToMajor } from '../../lib/currencyMinorUnits';
import { answerCents, readQuestion, type AskReading } from '../../lib/askBooks';
import { entryCurrencyTotal } from '../../lib/txFilters';
import { calculateAmountDue } from '../../lib/documentMath';
import type { ChartAccount, DimensionDefinition, DimensionNode, Transaction, TransactionLine } from '../../types';
import { FieldPath, type Firestore, type Query, type QueryDocumentSnapshot } from '../db/firestore';
import { parseFields, pickFields } from '../http/sparseFields';
import { CommandRefusal } from '../utils/commandExecutor';
import { runReportNamesDescription, runReportParamsDescription } from '../reports/reportContracts';
import { applyFieldPolicy, fieldPolicyFor, isReadablePath, RECORD_METADATA } from './assistantFieldPolicy';
import { companyScopeFor, dealInScope, type CompanyScope } from '../../areas/crm/domain/companyScope';
import type { Deal } from '../../areas/crm/model';
import { PAPER_LISTS, PRIVATE_PAPER_KINDS } from '../../areas/work/domain/papers';
import { PARTNER_COLLECTIONS, PARTNER_SAVED_LISTS } from '../../lib/agentPartnerContract';
import { partnerPolicyOf, cutTypedText, isTypedText } from './partnerRecordView';
import { RECORD_SEARCH_FIELDS, searchTokens } from '../../areas/search/domain/searchQuery';

/**
 * The assistant's read tools (CMD-1 "Tools for the assistant", built here on the sandbox handle as
 * SBX-1 says). Each is a thin wrapper over the existing data layer: the handle it is given is the
 * sandbox-scoped `getDb({ sandboxId })`, so every list, record and figure already includes the
 * draft steps and the person's live books underneath them. Nothing here calculates money: figures
 * come from the report routes (`run_report`, `explain_number`, `ask_books` delegate to them) and
 * `calculate` is the same rational-arithmetic evaluator the amount fields use.
 *
 * Reads are allow-listed twice: by collection (the reviewed book collections a person sees in the
 * app) and by field (credentials, links that grant access and hashes never leave the server). Text
 * inside a record is returned as data; nothing in it is executed or turned into a step.
 */
export const READ_COLLECTIONS = [
  'bills', 'budgets', 'chartAccounts', 'creditNotes', 'customers', 'deals', 'dimensionNodes', 'documents', 'employees', 'estimates',
  'fixedAssets', 'inventory', 'invoices', 'journalEntries', 'leads', 'loans', 'numberingSeries', 'paymentAllocations', 'payments',
  'periods', 'projects', 'purchaseOrders', 'reconciliations', 'recurring', 'stockMoves', 'taxRates', 'transactions',
  'vendorCredits', 'vendors',
] as const;
export type ReadCollection = (typeof READ_COLLECTIONS)[number];

/** Keys never returned by a read tool, at any depth. */
const HIDDEN_KEY = /(secret|token|hash|password|passcode|otp|apikey|signature|paymentlink|portallink|portalurl|signlink|accesscode)/i;

/** The text fields `search_records` matches, in the order they are shown. Shared with app search. */
const SEARCH_FIELDS = RECORD_SEARCH_FIELDS;

// A deliberately small scalar projection for the live, read-only assistant. It is not a
// general-purpose field-level permission system. Unknown/custom fields and nested objects never
// reach the model; add fields only after reviewing their meaning for every admitted collection.
const LIVE_RECORD_FIELDS = new Set([
  'id', 'name', 'number', 'invoiceNumber', 'billNumber', 'sku', 'code', 'status', 'type', 'category',
  'customerName', 'vendorName', 'currency', 'date', 'issueDate', 'dueDate', 'createdAt',
  'amountCents', 'balanceCents', 'totalAmountCents', 'taxAmountCents', 'writtenOffCents', 'quantity',
]);
// Additional identifiers are only exposed on the record type where they have reviewed meaning.
const LIVE_TYPE_FIELDS: Readonly<Record<string, readonly string[]>> = {
  invoices: ['exchangeRate'], bills: ['exchangeRate'], purchaseOrders: ['poNumber'], leads: ['companyName', 'source', 'ownerUid'], deals: ['title', 'stage', 'expectedCloseDate', 'expectedAmountCents', 'leadId', 'customerId', 'ownerUid'], fixedAssets: ['assetTag', 'purchaseDate', 'purchasePriceCents', 'salvageValueCents', 'usefulLifeYears', 'accumulatedDepreciationCents', 'depreciatedThrough', 'disposedOn'], payments: ['contactName'], loans: ['lender', 'reference'], periods: ['periodId'], stockMoves: ['itemName'],
};
// On a person/party collection the live projection is narrowed by that collection's field policy as well.
const liveFields = (collection: string) => {
  const policy = fieldPolicyFor(collection);
  return new Set([...LIVE_RECORD_FIELDS, ...(LIVE_TYPE_FIELDS[collection] ?? [])].filter(field => !policy || isReadablePath(field, policy)));
};
// #1029 / #1319 Phase 4: pay, direct deposit, banking, tax and personal identity keys (compared with case and
// separators removed). Withholding facts (filing status, allowances, local tax code) and national identity
// numbers are personal data the books do not need the model to see.
const LIVE_SENSITIVE_KEY = new RegExp('^(?:' + [
  'bankdetails', 'bankrouting', 'bankaccount', 'bankaccountnumber', 'routingcode', 'routingnumber', 'accountnumber', 'accountholder',
  'accountholdername', 'sortcode', 'iban', 'swift', 'swiftcode', 'bic',
  'taxid', 'taxnumber', 'vatnumber', 'ein', 'tin', 'businessnumber', 'contacttaxid',
  'salarycents', 'hourlyratecents', 'pretaxdeductionscents', 'deductions', 'filingstatus', 'allowances', 'localtaxcode',
  'ssn', 'socialsecuritynumber', 'sin', 'nationalid', 'nationalidnumber', 'idnumber', 'passport', 'passportnumber',
  'dateofbirth', 'birthdate', 'dob',
  // C05: a stored file itself (or a link that opens it), the text read from a scan, and free-form close papers
  'fileurls?', 'receipturl', 'ocrtext', 'workpapers',
].join('|') + ')$', 'i');
// Both patterns are tested on the key with case and separators (`_`, `-`, `.`, spaces, …) removed, so `api_key`,
// `access-code` and `PASS_CODE` are hidden like `apiKey`, `accessCode` and `passcode`. Removing characters never
// turns a match into a miss, so this is strictly wider than testing the raw key.
const normalizedKey = (key: string) => key.replace(/[^a-z0-9]/gi, '');
const isLiveSensitive = (key: string) => {
  const normalized = normalizedKey(key);
  return HIDDEN_KEY.test(normalized) || LIVE_SENSITIVE_KEY.test(normalized);
};
/** True when a read tool never returns this key (credentials and links, or the sensitive keys above). */
export const isSensitiveKey = isLiveSensitive;
const isMetadata = (key: string) => normalizedKey(key).toLowerCase() === 'metadata';
/** A dotted field path is unreadable when any of its segments is: filters and sort orders on it would leak it. */
const isSensitivePath = (path: string) => {
  const keys = path.split('.');
  const at = keys.findIndex(isMetadata);
  return keys.some(isLiveSensitive) || (at >= 0 && !isReadablePath(keys.slice(at + 1).join('.'), RECORD_METADATA));
};

/** Extra best-effort protection for report responses; arbitrary user-authored text is not classified. */
export function redactLiveReport(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redactLiveReport);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value as Record<string, unknown>)
    .filter(([key]) => !isLiveSensitive(key)).map(([key, inner]) => [key, redactLiveReport(inner)]));
  return value;
}

/** `partner`: an outside assistant whose owner let it read the books (partnerRecordView.ts). */
type ReadPolicy = 'sandbox' | 'live-assistant' | 'partner';
function liveScalar(value: unknown): boolean {
  return value === null || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean';
}
function liveRecord(record: Record<string, unknown>, collection: string): Record<string, unknown> {
  const allowed = liveFields(collection);
  return Object.fromEntries(Object.entries(record).filter(([key, value]) => allowed.has(key) && liveScalar(value)));
}

/** Collections whose lines (transactions/journal entries) or items (invoices/documents) are world-checked. */
const LINE_DETAIL_COLLECTIONS = new Set(['transactions', 'journalEntries']);
const ITEM_DETAIL_COLLECTIONS = new Set(['invoices', 'bills', 'estimates', 'creditNotes', 'vendorCredits', 'purchaseOrders', 'documents']);

/** The detail arrays this collection can disclose: lines for ledger entries, items for documents, or both defensively. */
function detailArrays(record: Record<string, unknown>, collection: string): TransactionLine[][] {
  const arrays: TransactionLine[][] = [];
  const add = (key: 'lines' | 'items') => {
    if (Array.isArray(record[key])) arrays.push(record[key] as TransactionLine[]);
  };
  if (LINE_DETAIL_COLLECTIONS.has(collection)) add('lines');
  else if (ITEM_DETAIL_COLLECTIONS.has(collection)) { add('items'); add('lines'); }
  else { add('lines'); add('items'); }
  return arrays;
}

/** Every explicit world assignment stored on one object: direct field, dimension map and world tags. */
function explicitWorlds(value: Record<string, unknown>): { values: string[]; invalid: boolean } {
  const values: string[] = [];
  let invalid = false;
  if (Object.hasOwn(value, 'worldId') && value.worldId !== undefined && value.worldId !== null) {
    if (typeof value.worldId !== 'string' || !value.worldId.trim()) invalid = true;
    else values.push(value.worldId);
  }
  const dimensions = value.dimensions;
  if (dimensions && typeof dimensions === 'object' && !Array.isArray(dimensions)) {
    for (const [key, raw] of Object.entries(dimensions as Record<string, unknown>)) {
      if (key.normalize('NFC').toLowerCase() !== 'world') continue;
      if (raw === undefined || raw === null) continue;
      if (typeof raw !== 'string' || !raw.trim()) invalid = true;
      else values.push(raw);
    }
  }
  const tags = Array.isArray(value.tags) ? value.tags : [];
  for (const tag of tags) {
    if (typeof tag !== 'string') continue;
    const separator = tag.indexOf(':');
    if (separator < 1 || tag.slice(0, separator).trim().normalize('NFC').toLowerCase() !== 'world') continue;
    const raw = tag.slice(separator + 1).trim();
    if (!raw) invalid = true;
    else values.push(raw);
  }
  return { values, invalid };
}

/** The company filter of the deals, by the axis these books call their company; read only when deals are asked for. */
async function dealScopeFor(db: Firestore, workspaceId: string, collections: readonly string[], worldScope: string | undefined): Promise<CompanyScope> {
  if (!worldScope || !collections.includes('deals')) return null;
  const workspace = (await db.collection('workspaces').doc(workspaceId).get()).data() as Record<string, unknown> | undefined;
  return workspace ? companyScopeFor({ ...workspace, assistantWorldScope: worldScope }, 'assistant') : null;
}

/** A scoped assistant sees only records carrying an explicit exact world value on every disclosed detail line. */
function hasExplicitWorld(record: unknown, worldId: string, collection: string, dealScope?: CompanyScope): boolean {
  if (!record || typeof record !== 'object' || Array.isArray(record)) return false;
  const document = record as Record<string, unknown>;
  // A CRM deal carries its company as a label on the deal itself, under the books' own company axis. No label means hidden.
  if (collection === 'leads') return false;
  if (collection === 'deals') return Boolean(dealScope && dealInScope(document as Pick<Deal, 'labels'>, dealScope));
  const header = explicitWorlds(document);
  // Every explicit header assignment must name the selected boundary; conflicting or empty values are withheld.
  if (header.invalid || header.values.some(value => value !== worldId)) return false;
  const arrays = detailArrays(document, collection);
  const populated = arrays.filter(array => array.length > 0);
  if (populated.length > 0) {
    return populated.every(items => items.every(item => {
      if (!item || typeof item !== 'object' || Array.isArray(item)) return false;
      const detail = explicitWorlds(item as unknown as Record<string, unknown>);
      // Each detail line must carry its own matching assignment; a header value never stands in for it.
      return !detail.invalid && detail.values.length > 0 && detail.values.every(value => value === worldId);
    }));
  }
  return header.values.length > 0;
}
function liveCollection(collection: string) {
  if (collection === 'employees') refuse('Employee records are not available in the read-only assistant');
}
function liveField(field: string, collection: string) {
  if (!liveFields(collection).has(field)) refuse(`That field is not available in the read-only assistant. The fields of ${collection} are: ${[...liveFields(collection)].join(', ')}`);
}

/**
 * What the writer/sandbox tools return for one record: the person/party field policy first (an allowlist, see
 * assistantFieldPolicy.ts), then the sensitive-key denylist at every depth for every collection.
 */
function sandboxRecord(record: Record<string, unknown>, collection: string): Record<string, unknown> {
  const policy = fieldPolicyFor(collection);
  return redact(policy ? applyFieldPolicy(record, policy) : record);
}
function sandboxField(field: string, collection: string) {
  const policy = fieldPolicyFor(collection);
  if (policy && !isReadablePath(field, policy)) refuse('That field is not readable');
}

/** One record as this caller may see it, and whether it may ask about a field. */
function shownRecord(record: Record<string, unknown>, collection: string, policy: ReadPolicy): Record<string, unknown> {
  if (policy === 'live-assistant') return liveRecord(record, collection);
  if (policy === 'sandbox') return sandboxRecord(record, collection);
  const own = partnerPolicyOf(collection);
  if (collection === 'chartAccounts') return cutTypedText(withoutStoredBalance(sandboxRecord(record, collection)));
  const shown = cutTypedText(own ? applyFieldPolicy(record, own) : sandboxRecord(record, collection));
  // a quote project's link on an invoice is shown at the top too, so a reader does not have to know metadata holds it
  const invoiceMeta = collection === 'invoices' && record.metadata && typeof record.metadata === 'object' && !Array.isArray(record.metadata) ? record.metadata as Record<string, unknown> : undefined;
  const withQuoteLink = invoiceMeta && (invoiceMeta.convertedFromEstimateId !== undefined || invoiceMeta.convertedFromEstimateNumber !== undefined || invoiceMeta.salesOrderPart !== undefined)
    ? { ...shown,
        ...(invoiceMeta.convertedFromEstimateId !== undefined ? { convertedFromEstimateId: invoiceMeta.convertedFromEstimateId } : {}),
        ...(invoiceMeta.convertedFromEstimateNumber !== undefined ? { convertedFromEstimateNumber: invoiceMeta.convertedFromEstimateNumber } : {}),
        ...(invoiceMeta.salesOrderPart !== undefined ? { salesOrderPart: invoiceMeta.salesOrderPart } : {}) }
    : shown;
  // what is still open, so nobody has to work it out from what was paid, credited and deposited
  return collection === 'invoices' || collection === 'bills' ? { ...withQuoteLink, balanceDueCents: OWES_NOTHING.has(String(record.status)) ? 0 : calculateAmountDue(record as Parameters<typeof calculateAmountDue>[0]) } : withQuoteLink;
}
const OWES_NOTHING = new Set(['draft', 'void', 'rejected', 'cancelled', 'paid']);
/** The balance kept on an account's own row is not its balance in the ledger (it starts at 0 and stays there): a report has that. */
function withoutStoredBalance({ balanceCents: _stored, ...record }: Record<string, unknown>): Record<string, unknown> { return record; }

/**
 * What the live assistant is shown, with every amount beside the currency it is in. A picked amount keeps its record's
 * currency. The stored total of a ledger entry in a foreign currency is in the books' currency, not the entry's (20,000 yen
 * is kept as 13000 cents): the entry's own amount goes beside its currency, the stored total under `inBooksCurrency`.
 */
async function withOwnCurrency(db: Firestore, workspaceId: string, collection: string, rows: Array<{ raw: Record<string, unknown>; shown: Record<string, unknown> }>): Promise<Array<Record<string, unknown>>> {
  let books: Promise<string | null> | undefined;
  const booksCurrency = () => (books ??= db.collection('workspaces').doc(workspaceId).get().then(doc => { const code = doc.data()?.currency; return typeof code === 'string' && code ? code.toUpperCase() : null; }));
  return Promise.all(rows.map(async ({ raw, shown }) => {
    if (typeof raw.currency !== 'string' || !raw.currency || !Object.keys(shown).some(key => key.endsWith('Cents'))) return shown;
    const out: Record<string, unknown> = { ...shown, currency: raw.currency };
    const lines = Array.isArray(raw.lines) ? raw.lines as TransactionLine[] : [];
    if (!LINE_DETAIL_COLLECTIONS.has(collection) || !lines.length || shown.totalAmountCents === undefined) return out;
    const home = await booksCurrency();
    if (home === raw.currency.toUpperCase()) return out;
    delete out.totalAmountCents;
    // lines at different rates, or already kept in the books' currency, do not add up to an amount of the entry's own
    const own = lines.every(l => (l.exchangeRate ?? raw.exchangeRate ?? 1) === (raw.exchangeRate ?? lines[0].exchangeRate ?? 1)) && !lines.every(l => l.baseAmountCents === l.amountCents);
    if (own) out.totalAmountCents = entryCurrencyTotal(raw as unknown as Transaction, home ?? '');
    if (home) out.inBooksCurrency = { currency: home, totalAmountCents: shown.totalAmountCents };
    return out;
  }));
}
function partnerField(field: string, collection: string) {
  if (isTypedText(field)) refuse('That field cannot be filtered or sorted on; search for words in it instead');
  const own = partnerPolicyOf(collection);
  if (own && !isReadablePath(field, own)) refuse('That field is not readable');
  sandboxField(field, collection);
}

/** Who reads: other people's hours are for owners and accountants, as on the Time page. */
interface Reader { uid: string; role?: string }
const tableOf = (collection: string) => (Object.hasOwn(PAPER_LISTS, collection) ? 'documents'
  // the program keeps them in `assets`; the table called fixedAssets is never written
  : collection === 'fixedAssets' ? 'assets' : collection);
const onlyOwnHours = (collection: string, reader?: Reader) => collection === 'timeEntries' && reader?.role !== 'owner' && reader?.role !== 'accountant';

/** The rows of one list: `documents` without the papers that are not for every member, or one kind of paper by its own name. */
export function recordsIn(db: Firestore, workspaceId: string, collection: string, reader?: Reader): Query {
  const rows = db.collection(tableOf(collection)).where('workspaceId', '==', workspaceId);
  if (collection === 'documents') return rows.where('kind', 'none-of', PRIVATE_PAPER_KINDS);
  if (!Object.hasOwn(PAPER_LISTS, collection)) return rows;
  const kind = rows.where('kind', '==', PAPER_LISTS[collection]);
  return onlyOwnHours(collection, reader) ? kind.where('person', '==', reader?.uid ?? '') : kind;
}
/** The same for one row that was asked for by its id. */
function isIn(collection: string, row: Record<string, unknown>, reader?: Reader): boolean {
  if (collection === 'documents') return !PRIVATE_PAPER_KINDS.includes(String(row.kind));
  if (!Object.hasOwn(PAPER_LISTS, collection)) return true;
  return row.kind === PAPER_LISTS[collection] && (!onlyOwnHours(collection, reader) || row.person === reader?.uid);
}

const MAX_LIMIT = 100;
export const RECORDS_PER_ANSWER_MAX = MAX_LIMIT;
/** One search reads a page at a time, and at most this many records of a kind and in all: it stays quick in large books. */
const SEARCH_PAGE = 500, SEARCH_SCAN = 10_000, SEARCH_SCAN_ALL = 30_000;

export function redact<T>(value: T): T {
  if (Array.isArray(value)) return value.map(redact) as unknown as T;
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, inner] of Object.entries(value as Record<string, unknown>)) {
      // PR-004: the sandbox door must strip the same sensitive keys the live assistant does (bank
      // routing/account, salary, tax ids), not only the credential/link patterns.
      if (isLiveSensitive(key)) continue;
      if (!isMetadata(key)) out[key] = redact(inner);
      else if (inner && typeof inner === 'object' && !Array.isArray(inner)) out[key] = applyFieldPolicy(inner as Record<string, unknown>, RECORD_METADATA);
    }
    return out as T;
  }
  return value;
}

const collectionSchema = z.enum(READ_COLLECTIONS);
const fieldName = trimmedNonempty.max(120).regex(/^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)*$/, 'Not a field name')
  // #1029: a field the result strips cannot be filtered, sorted or selected either — `where salaryCents > n`
  // with `count` would otherwise read a hidden value back one comparison at a time.
  .refine(f => !isSensitivePath(f), 'That field is not readable');
const scalar = z.union([z.string().max(1000), z.number().finite(), z.boolean(), z.null()]);
const whereSchema = z.object({
  field: fieldName,
  op: z.enum(['==', '!=', '<', '<=', '>', '>=', 'in', 'not-in', 'array-contains']),
  value: z.union([scalar, z.array(scalar).max(30)]),
}).strict();

export const listRecordsInput = z.object({
  collection: collectionSchema,
  where: z.array(whereSchema).max(10).optional(),
  orderBy: z.object({ field: fieldName, direction: z.enum(['asc', 'desc']).default('asc') }).strict().optional(),
  limit: integer.min(1).max(MAX_LIMIT).default(25),
  /** the `nextCursor` of the previous page */
  cursor: z.string().max(2000).optional(),
  fields: z.array(fieldName).max(50).optional(),
  count: z.boolean().default(false),
}).strict();

export const getRecordInput = z.object({ collection: collectionSchema, id: trimmedNonempty.max(400) }).strict();

export const searchRecordsInput = z.object({
  text: trimmedNonempty.max(200),
  collections: z.array(collectionSchema).min(1).max(READ_COLLECTIONS.length).default(['customers', 'vendors', 'invoices', 'bills', 'payments', 'transactions', 'chartAccounts', 'inventory', 'projects', 'documents']),
  limit: integer.min(1).max(MAX_LIMIT).default(20),
}).strict();

const partnerCollection = z.enum(PARTNER_COLLECTIONS);
/** The same three reads for an outside assistant: bank lines too, and nobody on the payroll. */
const partnerReadable = z.enum([...PARTNER_COLLECTIONS, ...PARTNER_SAVED_LISTS]);
export const partnerListInput = listRecordsInput.extend({ collection: partnerReadable });
export const partnerGetInput = getRecordInput.extend({ collection: partnerReadable });
export const partnerSearchInput = searchRecordsInput.extend({
  collections: z.array(partnerCollection).min(1).max(PARTNER_COLLECTIONS.length).default(['customers', 'vendors', 'invoices', 'bills', 'payments', 'transactions', 'bankLines', 'chartAccounts']),
});

export const calculateInput = z.object({
  /** +, -, *, / and parentheses over decimal amounts, e.g. "(1250.50 + 99) * 0.17" */
  expression: trimmedNonempty.max(500).optional(),
  /** several calculations in one call, e.g. ["4600 - 4200", "600 - 300"]; answered in the same order */
  expressions: z.array(trimmedNonempty.max(500)).min(1).max(20).optional(),
}).strict().refine(v => (v.expression === undefined) !== (v.expressions === undefined), 'Give expression or expressions, not both');

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
export const askBooksInput = z.object({
  question: trimmedNonempty.max(500),
  /** the day "this year" and "last month" are counted from; defaults to today in the workspace time zone. Not offered to the model. */
  today: day.optional(),
}).strict();

export const explainNumberInput = z.object({
  accountIds: z.array(id200).min(1).max(5000),
  startDate: day.optional(),
  endDate: day.optional(),
  labelDimension: z.string().max(100).optional(),
  labelValue: z.string().max(200).optional(),
  /** RCC-1: a label filter in the report's text form (labelExpression.ts), e.g. `region=NORTH|SOUTH;department!=SALES` */
  labels: z.string().max(2000).optional()
    .describe('Label filter: region=NORTH|SOUTH;project=LAUNCH;department!=SALES. Without startDate the answer is a balance: completeness "balance" includes opening balances; "labelled-balance" is the labelled entries only (opening balances carry no label) — say which.'),
}).strict();

export const runReportInput = z.object({
  /** the report's address under /api/v1/reports (e.g. `profit-and-loss`, `registry/profit-and-loss`, `registry/ar-aging-summary`, `trial-balance`) or /api/v1/balances */
  report: trimmedNonempty.max(80).regex(/^[a-z][a-z0-9-]*(\/[a-z][a-z0-9-]*)?$/, 'Name the report by its address')
    // HARD-2: named from the report contracts, so a model picks a report that exists instead of guessing "receivables-aging"
    .describe(runReportNamesDescription()),
  source: z.enum(['reports', 'balances']).default('reports'),
  /** its query parameters (period, basis, `labels`); `workspaceId` is supplied. A parameter the report does not take is refused (400). */
  params: z.record(z.string().max(80), z.union([z.string().max(2000), z.number(), z.boolean()])).default({})
    // RCC-1: written from the report contracts (reports/reportContracts.ts), so Flo is told which reports take labels
    .describe(runReportParamsDescription()),
}).strict();

function refuse(message: string, status = 400, code = 'INVALID_INPUT', details?: unknown): never {
  throw new CommandRefusal(message, status, code, details);
}

function encodeCursor(values: unknown[]): string {
  return Buffer.from(JSON.stringify(values), 'utf8').toString('base64url');
}

function decodeCursor(cursor: string): unknown[] {
  try {
    const parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    if (Array.isArray(parsed)) return parsed;
  } catch { /* fall through */ }
  return refuse('The cursor is not one this tool issued', 400, 'INVALID_CURSOR');
}

function fieldValue(record: Record<string, unknown>, path: string): unknown {
  return path.split('.').reduce<unknown>((value, part) => (value && typeof value === 'object' ? (value as Record<string, unknown>)[part] : undefined), record);
}

export async function listRecords(db: Firestore, workspaceId: string, raw: unknown, policy: ReadPolicy = 'sandbox', worldScope?: string, reader?: Reader) {
  const input = (policy === 'partner' ? partnerListInput : listRecordsInput).parse(raw);
  const checkField = policy === 'live-assistant' ? liveField : policy === 'partner' ? partnerField : sandboxField;
  if (policy === 'live-assistant') liveCollection(input.collection);
  // worked out for each answer, not stored: a filter on it would find nothing and look like a true answer
  if (policy === 'partner' && [...(input.where ?? []).map(row => row.field), input.orderBy?.field].includes('balanceDueCents')) refuse('balanceDueCents is worked out for each record, so it cannot be filtered or sorted on. Filter on status, or read ar-aging-summary or ap-aging-summary');
  for (const filter of input.where ?? []) checkField(filter.field, input.collection);
  if (input.orderBy) checkField(input.orderBy.field, input.collection);
  // a chosen field is only shown, so cut text may be chosen
  for (const field of input.fields ?? []) (policy === 'partner' && isTypedText(field) ? sandboxField : checkField)(field, input.collection);
  let query = recordsIn(db, workspaceId, input.collection, reader);
  for (const filter of input.where ?? []) {
    if (filter.field === 'workspaceId') continue;
    query = query.where(filter.field, filter.op, filter.value);
  }
  if (policy === 'live-assistant' && worldScope) {
    if (input.cursor) refuse('Pagination is unavailable with an assistant world boundary; narrow the filters.', 400, 'WORLD_SCOPE_LIMIT');
    const snapshot = await query.limit(2001).get();
    if (snapshot.docs.length > 2000) refuse('This result is too large to prove the assistant world boundary. Add filters and try again.', 400, 'WORLD_SCOPE_LIMIT');
    const dealScope = await dealScopeFor(db, workspaceId, [input.collection], worldScope);
    const rows = snapshot.docs
      .map(doc => ({ ...doc.data(), id: doc.id }) as Record<string, unknown>)
      .filter(record => hasExplicitWorld(record, worldScope, input.collection, dealScope));
    const orderField = input.orderBy?.field ?? 'id';
    const direction = input.orderBy?.direction === 'desc' ? -1 : 1;
    rows.sort((a, b) => {
      const av = orderField === 'id' ? a.id : fieldValue(a, orderField);
      const bv = orderField === 'id' ? b.id : fieldValue(b, orderField);
      if (av === bv) return String(a.id).localeCompare(String(b.id)) * direction;
      if (av === undefined || av === null) return -direction;
      if (bv === undefined || bv === null) return direction;
      const comparison = typeof av === 'number' && typeof bv === 'number' ? av - bv : String(av).localeCompare(String(bv));
      return Math.sign(comparison) * direction;
    });
    const page = rows.slice(0, input.limit);
    const fields = parseFields(input.fields?.join(','));
    return { collection: input.collection, records: await withOwnCurrency(db, workspaceId, input.collection, pickFields(page.map(row => liveRecord(row, input.collection)), fields).map((shown, i) => ({ raw: page[i], shown }))), nextCursor: null, ...(input.count ? { total: rows.length } : {}) };
  }
  const orderField = input.orderBy?.field ?? 'id';
  const direction = input.orderBy?.direction ?? 'asc';
  if (orderField !== 'id') query = query.orderBy(orderField, direction);
  query = query.orderBy(FieldPath.documentId(), direction);
  if (input.cursor) query = query.startAfter(...decodeCursor(input.cursor));
  const total = input.count ? (await query.count().get()).data().count : undefined;
  const snap = await query.limit(input.limit + 1).get();
  const rows = snap.docs.slice(0, input.limit).map(doc => ({ ...doc.data(), id: doc.id }) as Record<string, unknown>);
  const last = rows.at(-1);
  const cursorValue = last && orderField !== 'id' ? fieldValue(last, orderField) ?? null : null;
  // Cursors are only base64-encoded, not secret, and they reach the model: never put a nested value into one, in
  // either mode. A scalar here is on a path the checks above allowed, so the record itself shows the same value.
  if (snap.docs.length > input.limit && !liveScalar(cursorValue)) {
    refuse(policy === 'live-assistant' ? 'Cannot page by a non-scalar field in the read-only assistant' : 'Cannot page by a non-scalar field');
  }
  const nextCursor = snap.docs.length > input.limit && last
    ? encodeCursor(orderField === 'id' ? [last.id] : [cursorValue, last.id]) : null;
  const fields = parseFields(input.fields?.join(','));
  const picked = pickFields(rows.map(row => shownRecord(row, input.collection, policy)), fields);
  const records = policy === 'live-assistant' ? await withOwnCurrency(db, workspaceId, input.collection, picked.map((shown, i) => ({ raw: rows[i], shown }))) : picked;
  return { collection: input.collection, records, nextCursor, ...(total !== undefined ? { total } : {}) };
}

export async function getRecord(db: Firestore, workspaceId: string, raw: unknown, policy: ReadPolicy = 'sandbox', worldScope?: string, reader?: Reader) {
  const input = (policy === 'partner' ? partnerGetInput : getRecordInput).parse(raw);
  if (policy === 'live-assistant') liveCollection(input.collection);
  if (input.id.includes('/')) refuse('An id cannot contain a slash');
  const doc = await db.collection(tableOf(input.collection)).doc(input.id).get();
  const data = doc.data();
  if (!doc.exists || data?.workspaceId !== workspaceId || !isIn(input.collection, data, reader) || (policy === 'live-assistant' && worldScope && !hasExplicitWorld(data, worldScope, input.collection, await dealScopeFor(db, workspaceId, [input.collection], worldScope)))) refuse('No such record in these books', 404, 'NOT_FOUND');
  const record = shownRecord({ ...data, id: doc.id }, input.collection, policy);
  return { collection: input.collection, record: policy === 'live-assistant' ? (await withOwnCurrency(db, workspaceId, input.collection, [{ raw: data!, shown: record }]))[0] : record };
}

/** The records of a kind, page by page in the order of their ids, until the reader has enough. Stops short at `most` and says so. */
async function* recordsOfKind(db: Firestore, workspaceId: string, collection: string, most: number, cutShort: () => void, reader?: Reader): AsyncGenerator<QueryDocumentSnapshot> {
  const all = recordsIn(db, workspaceId, collection, reader);
  let last: string | undefined;
  for (let read = 0; ;) {
    const page = Math.min(SEARCH_PAGE, most - read);
    if (page <= 0) {
      const more = last === undefined || !(await all.orderBy(FieldPath.documentId()).startAfter(last).limit(1).get()).empty;
      return more ? cutShort() : undefined;
    }
    const { docs } = await (last === undefined ? all : all.orderBy(FieldPath.documentId()).startAfter(last)).limit(page).get();
    yield* docs;
    read += docs.length;
    if (docs.length < page) return;
    last = docs[docs.length - 1].id;
  }
}

const norm = (s: unknown) => (typeof s === 'string' ? s.normalize('NFC').toLocaleLowerCase() : typeof s === 'number' ? String(s) : '');

export async function searchRecords(db: Firestore, workspaceId: string, raw: unknown, policy: ReadPolicy = 'sandbox', worldScope?: string, reader?: Reader): Promise<{
  text: string; matches: Array<{ collection: string; id: string; matched: string; record: Record<string, unknown> }>; scannedPerCollection: number;
  onlySomeWordsMatched?: boolean; notSearched?: string; notAllSearched?: string[]; next?: string;
}> {
  const input = (policy === 'partner' ? partnerSearchInput : searchRecordsInput).parse(raw);
  if (policy === 'live-assistant') input.collections.forEach(liveCollection);
  const needle = norm(input.text);
  const dealScope = policy === 'live-assistant' ? await dealScopeFor(db, workspaceId, input.collections, worldScope) : null;
  const matches: Array<{ collection: string; id: string; matched: string; record: Record<string, unknown> }> = [];
  const raws = new Map<string, Record<string, unknown>>();
  const finish = (list: typeof matches) => policy !== 'live-assistant' ? Promise.resolve(list) : Promise.all(list.map(async m =>
    ({ ...m, record: (await withOwnCurrency(db, workspaceId, m.collection, [{ raw: raws.get(`${m.collection}/${m.id}`)!, shown: m.record }]))[0] })));
  // "Operating Checking Reserve Savings" names two accounts: with nothing for the whole text, records that hold at least two
  // of its words and half of them. One shared word ("Client") would answer a name that is not here with somebody else.
  const words = [...new Set(searchTokens(input.text).filter(word => word.length > 2))];
  const some: Array<{ hits: number; match: (typeof matches)[number] }> = [];
  // "not found" is not "not there" when a collection holds more than was read
  const cut: string[] = [];
  const notAll = (): { notAllSearched?: string[]; next?: string } => (cut.length ? { notAllSearched: cut, next: 'These hold more records than one search reads. Before you say something is not there, list them with a filter on date, name or number.' } : {});
  let read = 0;
  for (const [at, collection] of input.collections.entries()) {
    if (matches.length >= input.limit) break;
    // the long lists never use up what the kinds after them need: each of those keeps a page of its own
    const most = Math.min(SEARCH_SCAN, SEARCH_SCAN_ALL - read - SEARCH_PAGE * (input.collections.length - at - 1));
    // matching a hidden field would say what is in it, so only readable fields are searched
    const availableFields = policy === 'live-assistant' ? liveFields(collection) : null;
    const fieldPolicy = fieldPolicyFor(collection);
    const searchFields = SEARCH_FIELDS.filter(field => (availableFields ? availableFields.has(field) : !fieldPolicy || isReadablePath(field, fieldPolicy)));
    for await (const doc of recordsOfKind(db, workspaceId, collection, most, () => cut.push(collection), reader)) {
      read++;
      const data = doc.data() as Record<string, unknown>;
      if (policy === 'live-assistant' && worldScope && !hasExplicitWorld(data, worldScope, collection, dealScope)) continue;
      const shown = policy === 'partner' ? shownRecord({ ...data, id: doc.id }, collection, policy) : data;
      const field = searchFields.find(name => norm(shown[name]).includes(needle)) ?? (doc.id.toLowerCase().includes(needle) ? 'id' : undefined);
      const found = (matched: string) => {
        if (policy === 'live-assistant') raws.set(`${collection}/${doc.id}`, data);
        return { collection, id: doc.id, matched, record: policy === 'partner' ? shown : shownRecord({ ...data, id: doc.id }, collection, policy) };
      };
      if (!field) {
        if (worldScope || words.length < 2 || matches.length) continue;
        const best = searchFields.map(name => ({ name, hits: words.filter(word => norm(shown[name]).includes(word)).length })).sort((a, b) => b.hits - a.hits)[0];
        if (best && best.hits >= 2 && best.hits * 2 >= words.length) some.push({ hits: best.hits, match: found(best.name) });
        continue;
      }
      matches.push(found(field));
      if (matches.length >= input.limit) break;
    }
  }
  if (!matches.length && some.length) {
    return { text: input.text, matches: await finish(some.sort((a, b) => b.hits - a.hits).slice(0, input.limit).map(s => s.match)), onlySomeWordsMatched: true, scannedPerCollection: SEARCH_SCAN, ...notAll() };
  }
  // the assistant may not read notes, and people keep a supplier's own number there: "not found" is not "not in the books"
  const unread = policy === 'live-assistant' && !matches.length ? { notSearched: 'Notes are not searched, and a supplier\'s own reference is often only there. Before you say that a document is not in the books, look for it by the customer or supplier, the date and the amount.' } : {};
  return { text: input.text, matches: await finish(matches), scannedPerCollection: SEARCH_SCAN, ...notAll(), ...unread };
}

function calculateOne(expression: string, currency?: string) {
  // books in a currency with three digits (KWD) need the third one: 1234567 / 1000 is 1234.567, not 1234.57
  const fine = currency !== undefined && currencyDigits(currency) > 2;
  let cents: number;
  try { cents = evaluateAmountExpression(expression, fine ? currency : undefined); }
  catch (err) { refuse(err instanceof Error ? err.message : 'That expression could not be calculated', 400, 'INVALID_EXPRESSION'); }
  // currency-fixed: a plain calculation, in hundredths; only books with a third digit get their own
  return fine ? { expression, amount: minorToMajor(cents, currency) } : { expression, cents, amount: cents / 100 };
}

/** `currency`: the books' own, which only ever adds digits (never fewer than two). */
export function calculate(raw: unknown, currency?: string) {
  const input = calculateInput.parse(raw);
  // each sum stands alone: a bad one is reported on its own entry, the others still answer
  if (input.expressions) return { results: input.expressions.map(expression => {
    try { return calculateOne(expression, currency); }
    catch (err) { return { expression, error: err instanceof Error ? err.message : 'That expression could not be calculated' }; }
  }) };
  return calculateOne(input.expression!, currency);
}

/** What `ask_books` understood; the figure itself comes from the explain report on the same handle. */
export async function readBooksQuestion(db: Firestore, workspaceId: string, workspace: Record<string, unknown>, raw: unknown): Promise<{ question: string; reading: AskReading; today: string }> {
  const input = askBooksInput.parse(raw);
  const today = input.today ?? todayIn(typeof workspace.timezone === 'string' ? workspace.timezone : null);
  const [accounts, nodes] = await Promise.all([
    db.collection('chartAccounts').where('workspaceId', '==', workspaceId).get(),
    db.collection('dimensionNodes').where('workspaceId', '==', workspaceId).get(),
  ]);
  const reading = readQuestion(input.question, {
    accounts: accounts.docs.map(doc => ({ ...doc.data(), id: doc.id }) as ChartAccount),
    dimensions: Array.isArray(workspace.dimensions) ? workspace.dimensions as DimensionDefinition[] : [],
    // RCC-1: the value's own code is `data.id` (the row id is `${workspace}_${label}_${code}`); reading the row id as the
    // value made every labelled answer match nothing
    nodes: nodes.docs.map(doc => ({ id: doc.id, ...doc.data() }) as DimensionNode),
    today,
    ...(typeof workspace.fiscalYearStartMonth === 'number' ? { fiscalYearStartMonth: workspace.fiscalYearStartMonth } : {}),
  });
  return { question: input.question, reading, today };
}

export { answerCents };

import { minorToMajor } from '../../../lib/currencyMinorUnits';
import { getIsoCurrency } from '../../../lib/isoCurrencyReference';
import { byCodeUnit } from '../../../lib/codeUnitOrder';
import { formatMoney } from '../../../lib/moneyFormat';
import { entryCurrencyTotal } from '../../../lib/txFilters';
import type { Transaction } from '../../../types';
import { TASK_KIND, PRIVATE_PAPER_KINDS } from '../../work/server';
import type { SearchCollection, SearchDocument, SearchField } from '../domain/searchQuery';

export type SearchRole = 'owner' | 'accountant' | 'bookkeeper' | 'viewer';

/** Collections with a table and useful text for people search. */
export const SEARCH_COLLECTIONS = [
  'invoices', 'bills', 'estimates', 'purchaseOrders', 'creditNotes', 'vendorCredits',
  'customers', 'vendors', 'transactions', 'journalEntries', 'payments', 'projects',
  'inventory', 'documents', 'employees', 'chartAccounts', 'recurring', 'leads', 'deals',
] as const satisfies readonly SearchCollection[];

const LINE_TEXT_PATHS = [
  'items.description', 'items.name', 'items.sku', 'items.unit', 'items.unitLabel', 'items.notes', 'items.note', 'items.memo',
  'items.code', 'items.category', 'items.accountName', 'items.itemName', 'items.quantity', 'items.itemId',
  'lines.description', 'lines.name', 'lines.sku', 'lines.unit', 'lines.unitLabel', 'lines.notes', 'lines.note', 'lines.memo',
  'lines.code', 'lines.category', 'lines.accountName', 'lines.itemName', 'lines.quantity', 'lines.payee', 'lines.entityName',
];

const META_TEXT_PATHS = [
  'ocrText', 'metadata.ocrText', 'metadata.taxId', 'metadata.taxNumber', 'metadata.vatNumber', 'metadata.ein',
  'metadata.businessNumber', 'metadata.memo', 'metadata.note', 'metadata.notes',
];

const DOC_PATHS = [
  'number', 'invoiceNumber', 'billNumber', 'poNumber', 'customerName', 'vendorName', 'contactName', 'payee',
  'name', 'title', 'description', 'memo', 'notes', 'note', 'reference', 'status', 'currency', 'date',
  'issueDate', 'dueDate', 'expectedDate', 'expectedDeliveryDate', 'paidAt', 'paymentDate', 'receivedDate',
  'deliveryDate', 'createdAt', 'updatedAt', 'tags', 'email', 'phone', 'address', 'terms', 'paymentTerms',
  'website', 'reason', 'type', 'method', 'category', 'code', 'accountCode', 'sku', 'unit', 'amountText',
  ...META_TEXT_PATHS,
];

/**
 * The fields that MAY be searched, per collection. A field absent from this table is not searched,
 * whatever its name; a field added to a model or to `assistantFieldPolicy.ts` later stays hidden
 * until somebody reviews and names it here. Sensitive fields are named only in
 * SENSITIVE_SEARCHABLE_FIELDS for owners and accountants (the safe defaults in docs/FOR_YOU.md).
 */
export const SEARCHABLE_FIELDS = {
  invoices: [...DOC_PATHS, ...LINE_TEXT_PATHS],
  bills: [...DOC_PATHS, ...LINE_TEXT_PATHS],
  estimates: [...DOC_PATHS, ...LINE_TEXT_PATHS],
  purchaseOrders: [...DOC_PATHS, ...LINE_TEXT_PATHS],
  creditNotes: [...DOC_PATHS, ...LINE_TEXT_PATHS],
  vendorCredits: [...DOC_PATHS, ...LINE_TEXT_PATHS],
  transactions: [...DOC_PATHS, ...LINE_TEXT_PATHS, 'accountName', 'entityName', 'lender', 'periodId'],
  journalEntries: [...DOC_PATHS, ...LINE_TEXT_PATHS],
  payments: [...DOC_PATHS, 'accountName'],
  projects: [...DOC_PATHS, 'projectName', 'clientName'],
  inventory: [...DOC_PATHS, 'itemName', 'unitLabel', 'barcode', 'location', 'supplierName'],
  chartAccounts: [...DOC_PATHS, 'accountCode', 'subtype', 'taxCategory', 'classification', 'parentId'],
  recurring: [...DOC_PATHS, 'frequency', 'nextDate', 'endDate', 'startDate'],
  documents: [...DOC_PATHS, 'fileName', 'kind', 'record', 'record.type', 'record.label', 'record.id', 'assignee', 'createdBy', 'due'],
  employees: [
    'name', 'email', 'role', 'payFrequency', 'status', 'department', 'state', 'lastPayDate', 'createdAt', 'updatedAt',
    'workerType', 'payType', 'timeUid', 'bankAccountType', 'ptoHoursPerYear', 'ptoOpeningHours',
    'ptoTaken.date', 'ptoTaken.hours', 'ocrText', 'metadata.ocrText',
  ],
  customers: [
    'name', 'email', 'phone', 'status', 'pipelineStage', 'customerSegment', 'tags', 'address', 'currency',
    'deliveryMethod', 'linkedVendorId', 'groupId', 'noReminders', 'noStatements', 'importBatchId', 'createdAt', 'updatedAt',
    'taxId', 'taxNumber', 'vatNumber', 'ein', 'businessNumber',
    'contacts.name', 'contacts.email', 'contacts.phone', 'contacts.role',
    ...META_TEXT_PATHS,
  ],
  vendors: [
    'name', 'category', 'email', 'phone', 'billsExpected', 'type', 'status', 'pipelineStage', 'rating', 'tags',
    'address', 'currency', 'deliveryMethod', 'importBatchId', 'createdAt', 'updatedAt', 'paymentTerms', 'terms', 'website',
    'taxId', 'taxNumber', 'vatNumber', 'ein', 'businessNumber',
    'contacts.name', 'contacts.email', 'contacts.phone', 'contacts.role',
    ...META_TEXT_PATHS,
  ],
  leads: ['name', 'companyName', 'email', 'phone', 'taxNumber', 'source', 'notes', 'createdAt', 'updatedAt'],
  deals: ['title', 'currency', 'stage', 'lostReason', 'expectedCloseDate', 'closedAt', 'labels'],
} as const satisfies Record<(typeof SEARCH_COLLECTIONS)[number], readonly string[]>;

/** Policy-hidden fields that owners and accountants may still search, per the safe defaults. */
export const SENSITIVE_SEARCHABLE_FIELDS = {
  employees: [
    'salaryCents', 'hourlyRateCents', 'preTaxDeductionsCents', 'deductions', 'bankRouting', 'bankAccount',
    'filingStatus', 'allowances', 'localTaxCode', 'dimensions',
  ],
  vendors: ['bankDetails'],
  customers: ['bankDetails'],
} as const satisfies Partial<Record<(typeof SEARCH_COLLECTIONS)[number], readonly string[]>>;

/** Money fields allowed to feed amount matching; a field not named here is not an amount. */
export const AMOUNT_FIELDS = {
  invoices: ['amountCents', 'totalAmountCents', 'subtotalCents', 'taxAmountCents', 'balanceCents', 'amountDueCents'],
  bills: ['amountCents', 'totalAmountCents', 'subtotalCents', 'taxAmountCents', 'balanceCents', 'amountDueCents'],
  estimates: ['amountCents', 'totalAmountCents', 'subtotalCents', 'taxAmountCents', 'balanceCents', 'amountDueCents'],
  purchaseOrders: ['amountCents', 'totalAmountCents', 'subtotalCents', 'taxAmountCents', 'balanceCents', 'amountDueCents'],
  creditNotes: ['amountCents', 'remainingCents', 'subtotalCents', 'taxAmountCents', 'refundedCents'],
  vendorCredits: ['amountCents', 'remainingCents', 'subtotalCents', 'taxAmountCents', 'refundedCents'],
  payments: ['amountCents', 'totalAmountCents', 'appliedCents'],
  transactions: ['amountCents', 'totalAmountCents'],
  journalEntries: ['amountCents', 'totalAmountCents'],
  projects: ['budgetCents', 'actualCents', 'estimatedCents'],
  inventory: ['unitCostCents', 'priceCents', 'salePriceCents', 'purchasePriceCents'],
  customers: ['balanceCents', 'expectedRevenueCents'],
  vendors: ['balanceCents'],
  chartAccounts: ['balanceCents', 'openingBalanceCents'],
  recurring: ['amountCents', 'totalAmountCents'],
  documents: [],
  employees: ['salaryCents', 'hourlyRateCents', 'preTaxDeductionsCents'],
  leads: [],
  deals: ['expectedAmountCents'],
} as const satisfies Record<(typeof SEARCH_COLLECTIONS)[number], readonly string[]>;

export const LINE_AMOUNT_FIELDS = ['amountCents', 'rateCents', 'unitPriceCents', 'totalCents', 'priceCents', 'valueCents'] as const;

/** Every path the SQL search_text builder must include for a collection (roles combined). */
export function allSearchablePaths(collection: string): readonly string[] {
  const base = Object.hasOwn(SEARCHABLE_FIELDS, collection)
    ? SEARCHABLE_FIELDS[collection as keyof typeof SEARCHABLE_FIELDS] as readonly string[]
    : [];
  const sensitive = Object.hasOwn(SENSITIVE_SEARCHABLE_FIELDS, collection)
    ? (SENSITIVE_SEARCHABLE_FIELDS as Record<string, readonly string[]>)[collection] ?? []
    : [];
  return [...new Set([...base, ...sensitive])];
}

export function searchablePaths(collection: string, role: SearchRole): readonly string[] {
  const base = Object.hasOwn(SEARCHABLE_FIELDS, collection)
    ? SEARCHABLE_FIELDS[collection as keyof typeof SEARCHABLE_FIELDS] as readonly string[]
    : [];
  const sensitive = roleCanSeeSensitive(role) && Object.hasOwn(SENSITIVE_SEARCHABLE_FIELDS, collection)
    ? (SENSITIVE_SEARCHABLE_FIELDS as Record<string, readonly string[]>)[collection] ?? []
    : [];
  return [...new Set([...base, ...sensitive])];
}

const HIDDEN_ALWAYS = /(secret|token|hash|password|passcode|otp|apikey|signature|paymentlink|portallink|portalurl|signlink|accesscode|fileurl|fileurls|fileuri|receipturl|filedata|base64|storagepath|signedurl|timeuid)/i;
const BANK_AND_PAY = /^(bankdetails|bankrouting|bankaccount|bankaccountnumber|bankaccounttype|routingcode|routingnumber|accountnumber|accountholder|accountholdername|sortcode|iban|swift|swiftcode|bic|salarycents|hourlyratecents|pretaxdeductionscents|deductions|filingstatus|allowances|localtaxcode|ssn|socialsecuritynumber|sin|nationalid|nationalidnumber|idnumber|passport|passportnumber|dateofbirth|birthdate|dob)$/i;

const normalizedKey = (key: string) => key.replace(/[^a-z0-9]/gi, '');
const isHiddenKey = (key: string) => HIDDEN_ALWAYS.test(normalizedKey(key));
const isBankOrPay = (key: string) => BANK_AND_PAY.test(normalizedKey(key));

function roleCanSeeSensitive(role: SearchRole): boolean {
  return role === 'owner' || role === 'accountant';
}

const DATE_KEYS = new Set(['date', 'issueDate', 'dueDate', 'expectedDate', 'expectedDeliveryDate', 'expectedCloseDate', 'createdAt', 'updatedAt', 'paidAt', 'paymentDate', 'startDate', 'endDate', 'receivedDate', 'deliveryDate', 'closedAt', 'doneAt', 'nextDate']);
const STATUS_KEYS = ['status', 'approvalStatus', 'paymentStatus', 'state'];
const NUMERIC_TEXT_KEYS = new Set(['code', 'accountCode', 'quantity', 'hours', 'ptoHoursPerYear', 'ptoOpeningHours', 'rating', 'score', 'probability']);

const RECORD_TYPE: Record<string, { type: string; recordType?: string; tab?: string }> = {
  invoices: { type: 'invoice', recordType: 'invoice' },
  bills: { type: 'bill', recordType: 'bill' },
  estimates: { type: 'estimate', recordType: 'estimate' },
  purchaseOrders: { type: 'purchaseOrder', recordType: 'purchaseOrder' },
  creditNotes: { type: 'creditNote', recordType: 'creditNote' },
  vendorCredits: { type: 'vendorCredit', recordType: 'vendorCredit' },
  customers: { type: 'customer', recordType: 'customer' },
  vendors: { type: 'vendor', recordType: 'vendor' },
  transactions: { type: 'transaction', recordType: 'transaction' },
  journalEntries: { type: 'journalEntry', recordType: 'journalEntry' },
  payments: { type: 'payment', recordType: 'payment' },
  projects: { type: 'project', recordType: 'project' },
  inventory: { type: 'item', recordType: 'item' },
  chartAccounts: { type: 'account', recordType: 'account' },
  recurring: { type: 'recurring', recordType: 'recurring' },
  employees: { type: 'employee', tab: 'payroll' },
  documents: { type: 'document', recordType: 'document' },
  leads: { type: 'lead', recordType: 'lead' },
  deals: { type: 'deal', recordType: 'deal' },
};

function labelOf(key: string, asTask = false): string {
  if (asTask && key === 'record') return 'taskRecord';
  if (key === 'notes' || key === 'note' || key === 'memo') return 'note';
  if (key === 'phone' || key === 'phoneNumber') return 'phone';
  if (['taxId', 'taxNumber', 'vatNumber', 'ein', 'businessNumber'].includes(key)) return 'taxNumber';
  if (key === 'email') return 'email';
  if (key === 'description') return 'description';
  if (key === 'title') return 'title';
  if (key === 'name') return 'name';
  if (['number', 'invoiceNumber', 'billNumber', 'poNumber', 'reference', 'fileName', 'orderId'].includes(key)) return 'number';
  if (key === 'address') return 'address';
  if (key === 'tags') return 'tag';
  if (key === 'bankDetails') return 'bankDetails';
  if (DATE_KEYS.has(key)) return 'date';
  if (STATUS_KEYS.includes(key)) return 'status';
  if (key === 'ocrText') return 'ocrText';
  return key;
}

function currencyOf(data: Record<string, unknown>): string | null {
  if (typeof data.currency !== 'string') return null;
  const text = data.currency.trim();
  if (!text || !getIsoCurrency(text)) return null;
  return text.toUpperCase();
}

function flattenScalars(value: unknown, depth = 0): string[] {
  if (value === null || value === undefined) return [];
  if (typeof value === 'string') {
    const text = value.trim();
    return text ? [text.slice(0, 4000)] : [];
  }
  if (typeof value === 'number') return Number.isFinite(value) ? [String(value)] : [];
  if (depth > 3) return [];
  if (Array.isArray(value)) return value.flatMap(item => flattenScalars(item, depth + 1));
  if (typeof value === 'object') {
    return Object.entries(value as Record<string, unknown>).flatMap(([key, child]) => isHiddenKey(key) ? [] : flattenScalars(child, depth + 1));
  }
  return [];
}

function readPath(raw: Record<string, unknown>, path: string): unknown {
  const dot = path.indexOf('.');
  if (dot < 0) return raw[path];
  const root = raw[path.slice(0, dot)];
  const rest = path.slice(dot + 1);
  const take = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.flatMap(item => take(item));
    if (value && typeof value === 'object') return (value as Record<string, unknown>)[rest];
    return undefined;
  };
  return take(root);
}

/**
 * Turn one record into searchable fields. Only fields named in SEARCHABLE_FIELDS for this
 * collection (and, for pay/bank fields, SENSITIVE_SEARCHABLE_FIELDS for an owner/accountant) are
 * read. Everything else is absent before matching, so it cannot affect a result, its snippet,
 * its rank or the count.
 */
export function buildSearchDocument(
  collection: string,
  id: string,
  raw: Record<string, unknown>,
  role: SearchRole,
  requestedWorkspaceId?: string,
  homeCurrency?: string,
): SearchDocument | null {
  if (requestedWorkspaceId && raw.workspaceId !== undefined && String(raw.workspaceId) !== requestedWorkspaceId) return null;
  const canSensitive = roleCanSeeSensitive(role);
  const asTask = collection === 'documents' && raw.kind === TASK_KIND;
  if (collection === 'documents' && !asTask && PRIVATE_PAPER_KINDS.includes(String(raw.kind || ''))) return null;
  const currency = currencyOf(raw);
  const fields: SearchField[] = [];
  const amounts: number[] = [];
  const dates: string[] = [];
  const statuses: string[] = [];
  const allowed = new Set(searchablePaths(collection, role));
  const readableKey = (key: string): boolean => {
    if (isHiddenKey(key)) return false;
    if (!canSensitive && isBankOrPay(key)) return false;
    return true;
  };

  const addAmount = (centsValue: unknown) => {
    if (!currency || typeof centsValue !== 'number' || !Number.isFinite(centsValue)) return;
    const major = minorToMajor(centsValue, currency);
    amounts.push(major);
    // Show each amount with its currency through the shared money formatter, never as folded digits.
    fields.push({ key: 'amount', value: formatMoney(Math.abs(centsValue), currency), weight: 2 });
  };

  const addField = (key: string, value: unknown, opts: { line?: number; weight?: 1 | 2 | 3 } = {}) => {
    if (value === null || value === undefined) return;
    if (typeof value === 'number') {
      if (!Number.isFinite(value) || !NUMERIC_TEXT_KEYS.has(key)) return;
      fields.push({ key, value: String(value), ...(opts.line ? { line: opts.line } : {}), ...(opts.weight ? { weight: opts.weight } : {}) });
      return;
    }
    if (typeof value !== 'string') return;
    const text = value.trim();
    if (!text) return;
    fields.push({ key, value: text.slice(0, 40_000), ...(opts.line ? { line: opts.line } : {}), ...(opts.weight ? { weight: opts.weight } : {}) });
  };

  // Lines/items are handled one by one so a result says "line 2".
  const detailRows = Array.isArray(raw.items) ? raw.items : Array.isArray(raw.lines) ? raw.lines : [];
  const hasLinePaths = [...allowed].some(path => path.startsWith('items.') || path.startsWith('lines.'));
  if (hasLinePaths) {
    const itemKeys = new Set([...allowed]
      .filter(path => path.startsWith('items.') || path.startsWith('lines.'))
      .map(path => path.slice(path.indexOf('.') + 1)));
    detailRows.forEach((row, index) => {
      if (!row || typeof row !== 'object') return;
      const item = row as Record<string, unknown>;
      const text: string[] = [];
      for (const key of itemKeys) {
        if (!readableKey(key)) continue;
        const value = item[key];
        if (value === null || value === undefined || typeof value === 'boolean') continue;
        if (typeof value === 'string' || typeof value === 'number') {
          const part = String(value).trim();
          if (part && part.length <= 4000) text.push(part);
        }
      }
      if (text.length) fields.push({ key: 'line', value: text.join(' ').slice(0, 40_000), line: index + 1, weight: 2 });
      for (const amountKey of LINE_AMOUNT_FIELDS) {
        // Entries without a books currency show no amount, not even from a line, never a dollar default.
        if ((collection === 'transactions' || collection === 'journalEntries') && !homeCurrency) continue;
        addAmount(item[amountKey]);
      }
    });
  }

  let yieldedTitle = false;
  let yieldedPrimary = false;
  const sensitiveForCollection = Object.hasOwn(SENSITIVE_SEARCHABLE_FIELDS, collection)
    ? (SENSITIVE_SEARCHABLE_FIELDS as Record<string, readonly string[]>)[collection] ?? []
    : [];
  if (collection === 'transactions' || collection === 'journalEntries') {
    // A foreign entry keeps its total in the books' currency and its lines in their own. Without
    // the books' own currency there is no safe amount to show, never a dollar default.
    if (currency && homeCurrency) addAmount(entryCurrencyTotal(raw as unknown as Transaction, homeCurrency));
  } else {
    for (const key of AMOUNT_FIELDS[collection as keyof typeof AMOUNT_FIELDS] ?? []) {
      if (!readableKey(key)) continue;
      if (sensitiveForCollection.includes(key) && !allowed.has(key)) continue;
      addAmount(raw[key]);
    }
  }

  for (const path of [...allowed].sort(byCodeUnit)) {
    if (path.startsWith('items.') || path.startsWith('lines.')) continue;
    const key = path.includes('.') ? path.slice(path.lastIndexOf('.') + 1) : path;
    if (!readableKey(key)) continue;
    if (path === 'contacts.name' || path === 'contacts.email' || path === 'contacts.phone' || path === 'contacts.role'
      || path === 'ptoTaken.date' || path === 'ptoTaken.hours') {
      const value = readPath(raw, path);
      const values = Array.isArray(value) ? value : [value];
      for (const one of values) {
        if (one === null || one === undefined) continue;
        if (path === 'ptoTaken.hours' && typeof one === 'number') addField('hours', one, { weight: 2 });
        else if (typeof one === 'string' || typeof one === 'number') {
          const text = String(one).trim();
          if (!text) continue;
          if (/^\d{4}-\d{2}-\d{2}/.test(text)) {
            dates.push(text.slice(0, 10));
            addField('date', text.slice(0, 10), { weight: 3 });
          } else {
            addField(key === 'name' || key === 'email' || key === 'phone' || key === 'role' ? 'contact' : labelOf(key, asTask), text, { weight: 2 });
          }
        }
      }
      continue;
    }
    const value = readPath(raw, path);

    if (path === 'ocrText') {
      if (typeof value === 'string' && value.trim()) fields.push({ key: 'ocrText', value: value.trim().slice(0, 40_000), weight: 3 });
      continue;
    }
    if (DATE_KEYS.has(path) && typeof value === 'string' && /^\d{4}-\d{2}-\d{2}/.test(value.trim())) {
      const date = value.trim().slice(0, 10);
      dates.push(date);
      addField('date', date, { weight: 3 });
      continue;
    }
    if (path === 'tags' && Array.isArray(value)) {
      const tags = value.filter((v): v is string | number => typeof v === 'string' || typeof v === 'number').map(String).map(s => s.trim()).filter(Boolean);
      if (tags.length) addField('tag', tags.join(' '), { weight: 2 });
      continue;
    }
    if (value && typeof value === 'object') {
      const parts = flattenScalars(value);
      if (parts.length) addField(labelOf(key, asTask), parts.join(' '), { weight: 2 });
      continue;
    }
    if (typeof value === 'number') {
      if (NUMERIC_TEXT_KEYS.has(key)) addField(key, value, { weight: 2 });
      continue;
    }
    if (typeof value !== 'string') continue;
    const trimmed = value.trim();
    if (!trimmed) continue;
    if (/^\d{4}-\d{2}-\d{2}/.test(trimmed)) {
      dates.push(trimmed.slice(0, 10));
      if (DATE_KEYS.has(key)) addField('date', trimmed.slice(0, 10), { weight: 3 });
      continue;
    }
    if (STATUS_KEYS.includes(key)) statuses.push(trimmed);
    const label = labelOf(key, asTask);
    const weight = ['name', 'number', 'title'].includes(label) ? 1 : 2;
    addField(label, trimmed, { weight });
    if (weight === 1) {
      yieldedPrimary = true;
      if (label === 'name' || label === 'title' || label === 'number') yieldedTitle = true;
    }
  }

  for (const path of [...allowed].sort(byCodeUnit)) {
    if (!path.startsWith('metadata.')) continue;
    const metaKey = path.slice('metadata.'.length);
    if (metaKey === 'ocrText' || !readableKey(metaKey)) continue;
    const value = raw.metadata && typeof raw.metadata === 'object' && !Array.isArray(raw.metadata)
      ? (raw.metadata as Record<string, unknown>)[metaKey]
      : undefined;
    if (typeof value === 'string' || typeof value === 'number') {
      const label = ['taxId', 'taxNumber', 'vatNumber', 'ein', 'businessNumber'].includes(metaKey) ? 'taxNumber'
        : ['memo', 'note', 'notes'].includes(metaKey) ? 'note' : metaKey;
      addField(label, value, { weight: 2 });
    }
  }

  // OCR text read from a scan or attachment follows its record for every role in the workspace.
  const metadata = raw.metadata && typeof raw.metadata === 'object' && !Array.isArray(raw.metadata)
    ? raw.metadata as Record<string, unknown>
    : {};
  const metaOcr = allowed.has('metadata.ocrText') && typeof metadata.ocrText === 'string' ? metadata.ocrText.trim() : '';
  if (metaOcr) fields.push({ key: 'ocrText', value: metaOcr.slice(0, 40_000), weight: 3 });

  if (asTask) {
    if (typeof raw.due === 'string') {
      dates.push(raw.due.slice(0, 10));
      addField('due', raw.due.slice(0, 10), { weight: 3 });
    }
    if (typeof raw.status === 'string') statuses.push(raw.status);
  }
  if (typeof raw.due === 'string' && !dates.includes(raw.due.slice(0, 10)) && allowed.has('due')) dates.push(raw.due.slice(0, 10));

  const pick = (...keys: string[]): string | undefined => {
    for (const key of keys) {
      if (!allowed.has(key) || !readableKey(key)) continue;
      const value = raw[key];
      if (typeof value === 'string' && value.trim()) return value.trim();
      if (typeof value === 'number' && Number.isFinite(value)) return String(value);
    }
    return undefined;
  };
  const info = collection === 'documents' && asTask
    ? { type: 'task', tab: 'tasks' }
    : collection === 'documents'
      ? { type: 'document', recordType: 'document' }
      : RECORD_TYPE[collection] ?? { type: collection };
  const ownTitle = asTask
    ? [pick('title'), 'task'].filter(Boolean)
    : collection === 'documents'
      ? [pick('name', 'fileName', 'title', 'number') || id]
      : [pick('number', 'invoiceNumber', 'billNumber', 'poNumber', 'name', 'title', 'reference', 'description') || id];
  const partyName = !asTask && collection !== 'documents'
    ? pick('customerName', 'vendorName', 'contactName', 'payee') || (collection === 'leads' ? pick('companyName') : undefined)
    : undefined;
  const title = [...ownTitle, ...(partyName ? [partyName] : [])].filter(Boolean).map(String).join(' · ') || id;
  const subtitle = asTask
    ? [pick('status'), pick('due')].filter(Boolean).join(' · ')
    : [pick('vendorName', 'customerName'), pick('email'), pick('status')].filter(Boolean).join(' · ');

  // If the collection has no title field captured yet (e.g. a custom title), add it with title weight.
  if (!yieldedTitle && !yieldedPrimary) {
    fields.unshift({ key: asTask ? 'title' : 'name', value: title, weight: 1 });
  }

  return {
    collection,
    id,
    title,
    subtitle,
    type: info.type,
    fields,
    amounts: [...new Set(amounts)].slice(0, 40),
    dates: [...new Set(dates)].slice(0, 20),
    statuses: [...new Set(statuses)].slice(0, 10),
    nav: info.recordType ? { recordType: info.recordType } : { tab: info.tab || 'dashboard' },
  };
}

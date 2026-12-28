import { currencyDigits, minorToMajor } from '../../../lib/currencyMinorUnits';
import { TASK_KIND } from '../../work/domain/tasks';
import { PRIVATE_PAPER_KINDS } from '../../work/domain/papers';
import type { SearchDocument, SearchField } from '../domain/searchQuery';

export type SearchRole = 'owner' | 'accountant' | 'bookkeeper' | 'viewer';

/** Collections with a table and useful text for people search. */
export const SEARCH_COLLECTIONS = [
  'invoices', 'bills', 'estimates', 'purchaseOrders', 'creditNotes', 'vendorCredits',
  'customers', 'vendors', 'transactions', 'journalEntries', 'payments', 'projects',
  'inventory', 'documents', 'employees', 'chartAccounts', 'recurring',
] as const;

const HIDDEN_ALWAYS = /(secret|token|hash|password|passcode|otp|apikey|signature|paymentlink|portallink|portalurl|signlink|accesscode|fileurl|fileurls|fileuri|receipturl|filedata|base64|storagepath|signedurl)/i;
const BANK_AND_PAY = /^(bankdetails|bankrouting|bankaccount|bankaccountnumber|bankaccounttype|routingcode|routingnumber|accountnumber|accountholder|accountholdername|sortcode|iban|swift|swiftcode|bic|salarycents|hourlyratecents|pretaxdeductionscents|deductions|filingstatus|allowances|localtaxcode|ssn|socialsecuritynumber|sin|nationalid|nationalidnumber|idnumber|passport|passportnumber|dateofbirth|birthdate|dob)$/i;

const normalizedKey = (key: string) => key.replace(/[^a-z0-9]/gi, '');
const isHiddenKey = (key: string) => HIDDEN_ALWAYS.test(normalizedKey(key));
const isBankOrPay = (key: string) => BANK_AND_PAY.test(normalizedKey(key));

function roleCanSeeSensitive(role: SearchRole): boolean {
  return role === 'owner' || role === 'accountant';
}

function addField(fields: SearchField[], key: string, value: unknown, opts: { line?: number; weight?: 1 | 2 | 3 } = {}): void {
  if (value === null || value === undefined) return;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return;
    const text = String(value);
    if (text.length > 120) return;
    fields.push({ key, value: text, ...(opts.line ? { line: opts.line } : {}), ...(opts.weight ? { weight: opts.weight } : {}) });
    return;
  }
  if (typeof value === 'string') {
    const text = value.trim();
    if (!text) return;
    fields.push({ key, value: text.slice(0, 40_000), ...(opts.line ? { line: opts.line } : {}), ...(opts.weight ? { weight: opts.weight } : {}) });
    return;
  }
  if (Array.isArray(value)) {
    const scalars = value.filter(v => typeof v === 'string' || typeof v === 'number').map(String).map(s => s.trim()).filter(Boolean);
    if (scalars.length) addField(fields, key, scalars.join(' '), opts);
    return;
  }
  if (typeof value === 'object') {
    const parts: string[] = [];
    const walk = (obj: Record<string, unknown>, depth: number) => {
      if (depth > 3) return;
      for (const [childKey, childValue] of Object.entries(obj)) {
        if (isHiddenKey(childKey)) continue;
        if (childValue === null || childValue === undefined) continue;
        if (typeof childValue === 'string' || typeof childValue === 'number') {
          const text = String(childValue).trim();
          if (text && text.length <= 1000) parts.push(text);
        } else if (Array.isArray(childValue)) {
          for (const item of childValue) {
            if (typeof item === 'string' || typeof item === 'number') parts.push(String(item));
            else if (item && typeof item === 'object') walk(item as Record<string, unknown>, depth + 1);
          }
        } else if (typeof childValue === 'object') {
          walk(childValue as Record<string, unknown>, depth + 1);
        }
      }
    };
    walk(value as Record<string, unknown>, 0);
    if (parts.join(' ').trim()) addField(fields, key, parts.join(' '), opts);
  }
}

function currencyOf(data: Record<string, unknown>): string {
  return typeof data.currency === 'string' && data.currency ? data.currency : 'USD';
}

const DATE_KEYS = new Set(['date', 'issueDate', 'dueDate', 'expectedDate', 'expectedDeliveryDate', 'createdAt', 'updatedAt', 'paidAt', 'paymentDate', 'startDate', 'endDate', 'receivedDate', 'deliveryDate', 'closedAt', 'doneAt']);
const STATUS_KEYS = ['status', 'approvalStatus', 'paymentStatus', 'state'];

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
};

const DOCUMENT_COLLECTIONS = new Set(['invoices', 'bills', 'estimates', 'purchaseOrders', 'creditNotes', 'vendorCredits']);
const PARTY_COLLECTIONS = new Set(['customers', 'vendors']);

/**
 * Turn one record into searchable fields. Hidden fields are removed here, before matching,
 * so they cannot affect a result, its snippet, its rank or the count.
 */
export function buildSearchDocument(
  collection: string,
  id: string,
  raw: Record<string, unknown>,
  role: SearchRole,
  requestedWorkspaceId?: string,
): SearchDocument | null {
  if (requestedWorkspaceId && raw.workspaceId !== undefined && String(raw.workspaceId) !== requestedWorkspaceId) return null;
  const canSensitive = roleCanSeeSensitive(role);
  const asTask = collection === 'documents' && raw.kind === TASK_KIND;
  if (collection === 'documents' && !asTask && PRIVATE_PAPER_KINDS.includes(String(raw.kind || ''))) return null;
  const currency = currencyOf(raw);
  const digits = currencyDigits(currency);
  const fields: SearchField[] = [];
  const amounts: number[] = [];
  const dates: string[] = [];
  const statuses: string[] = [];

  const addAmount = (key: string, centsValue: unknown) => {
    if (typeof centsValue !== 'number' || !Number.isFinite(centsValue)) return;
    const major = minorToMajor(centsValue, currency);
    amounts.push(major);
    const formatted = new Intl.NumberFormat('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(Math.abs(major));
    fields.push({ key: 'amount', value: formatted, weight: 2 });
    fields.push({ key: 'amount', value: String(Math.abs(centsValue)), weight: 2 });
  };

  const readableValue = (key: string, value: unknown): boolean => {
    if (isHiddenKey(key)) return false;
    if (!canSensitive && isBankOrPay(key)) return false;
    return true;
  };

  // Lines/items are handled one by one so a result says "line 2".
  const items = Array.isArray(raw.items) ? raw.items : [];
  const lines = Array.isArray(raw.lines) ? raw.lines : [];
  const detailRows = items.length ? items : lines;
  detailRows.forEach((row, index) => {
    if (!row || typeof row !== 'object') return;
    const item = row as Record<string, unknown>;
    const text: string[] = [];
    for (const [key, value] of Object.entries(item)) {
      if (key === 'amountCents' || key === 'rateCents' || key === 'unitPriceCents' || key === 'totalCents' || key === 'priceCents') {
        if (typeof value === 'number') amounts.push(minorToMajor(value, currency));
        continue;
      }
      if (!readableValue(key, value)) continue;
      if (typeof value === 'string' || typeof value === 'number') {
        const part = String(value).trim();
        if (part) text.push(part);
      }
    }
    if (text.length) fields.push({ key: 'line', value: text.join(' '), line: index + 1, weight: 2 });
  });

  let ocrText = '';
  let metadata: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (key === 'workspaceId' || key === 'id' || key === 'items' || key === 'lines' || key === 'kind') continue;
    if (key === 'address' || key === 'contacts' || key === 'bankDetails' || key === 'dimensions') {
      if (readableValue(key, value)) addField(fields, key === 'address' ? 'address' : key === 'contacts' ? 'contact' : key === 'bankDetails' ? 'bankDetails' : 'labels', value, { weight: 2 });
      continue;
    }
    if (key === 'metadata' && value && typeof value === 'object' && !Array.isArray(value)) {
      metadata = value as Record<string, unknown>;
      continue;
    }
    if (key === 'tags') {
      addField(fields, 'tag', value, { weight: 2 });
      continue;
    }
    if (key.endsWith('Cents') && typeof value === 'number') {
      if (readableValue(key, value)) addAmount('amount', value);
      continue;
    }
    if (!readableValue(key, value)) continue;
    if (typeof value === 'string') {
      const trimmed = value.trim();
      if (!trimmed) continue;
      if (/^\d{4}-\d{2}-\d{2}/.test(trimmed)) {
        dates.push(trimmed.slice(0, 10));
        if (DATE_KEYS.has(key)) addField(fields, 'date', trimmed.slice(0, 10), { weight: 3 });
        continue;
      }
      if (STATUS_KEYS.includes(key)) statuses.push(trimmed);
      const label = key === 'notes' || key === 'note' || key === 'memo' || key === 'noteLog' ? 'note'
        : key === 'phone' || key === 'phoneNumber' ? 'phone'
          : key === 'taxId' || key === 'taxNumber' || key === 'vatNumber' || key === 'ein' || key === 'businessNumber' ? 'taxNumber'
            : key === 'email' ? 'email'
              : key === 'description' ? 'description'
                : key === 'title' ? 'title'
                  : key === 'name' ? 'name'
                    : key === 'number' || key === 'invoiceNumber' || key === 'billNumber' || key === 'poNumber' || key === 'reference' ? 'number'
                      : key;
      addField(fields, label, trimmed, { weight: ['name', 'number', 'title'].includes(label) ? 1 : 2 });
      continue;
    }
    if (typeof value === 'number') {
      if (STATUS_KEYS.includes(key)) continue;
      // Numbers other than the known amount fields are useful identifiers (account codes, quantities).
      if (key === 'code' || key === 'accountCode' || key === 'quantity' || key === 'hours') addField(fields, key, value, { weight: 2 });
      continue;
    }
    if (typeof value === 'boolean') continue;
    if (Array.isArray(value)) {
      if (key === 'tags') addField(fields, 'tag', value, { weight: 2 });
      else if (key === 'contacts') addField(fields, 'contact', value, { weight: 2 });
      continue;
    }
    if (value && typeof value === 'object') {
      // Nesting is flattened only if every key is readable for this role.
      const obj = value as Record<string, unknown>;
      if (Object.keys(obj).every(k => readableValue(k, obj[k]))) addField(fields, key === 'record' && asTask ? 'taskRecord' : key, obj, { weight: 2 });
    }
  }

  // OCR text read from a scan or attachment is searchable by everyone in the workspace, but only
  // on a record that is itself visible (the SQL query is workspace-scoped and private papers are skipped).
  if (typeof raw.ocrText === 'string') ocrText = raw.ocrText;
  for (const [metaKey, metaValue] of Object.entries(metadata)) {
    if (metaKey === 'ocrText') continue;
    if (!readableValue(metaKey, metaValue)) continue;
    if (typeof metaValue === 'string' || typeof metaValue === 'number') {
      const label = metaKey === 'taxId' || metaKey === 'taxNumber' || metaKey === 'vatNumber' || metaKey === 'ein' || metaKey === 'businessNumber' ? 'taxNumber'
        : metaKey === 'memo' || metaKey === 'note' || metaKey === 'notes' ? 'note' : metaKey;
      addField(fields, label, metaValue, { weight: 2 });
    }
  }
  if (typeof metadata.ocrText === 'string') ocrText = metadata.ocrText;
  if (ocrText.trim()) fields.push({ key: 'ocrText', value: ocrText.trim().slice(0, 40_000), weight: 3 });
  if (asTask) {
    addField(fields, 'title', raw.title, { weight: 1 });
    addField(fields, 'note', raw.note, { weight: 2 });
    if (raw.record && typeof raw.record === 'object') {
      const record = raw.record as Record<string, unknown>;
      addField(fields, 'taskRecord', [record.type, record.label, record.id].filter(Boolean).join(' '), { weight: 2 });
    }
    if (typeof raw.due === 'string') {
      dates.push(raw.due.slice(0, 10));
      addField(fields, 'due', raw.due.slice(0, 10), { weight: 3 });
    }
    if (typeof raw.status === 'string') statuses.push(raw.status);
  }
  if (typeof raw.due === 'string' && !dates.includes(raw.due.slice(0, 10))) dates.push(raw.due.slice(0, 10));

  // Party and employee collections get explicit readable labels for common person fields.
  if (PARTY_COLLECTIONS.has(collection)) {
    addField(fields, 'address', raw.address, { weight: 2 });
    for (const key of ['phone', 'email', 'taxId', 'taxNumber', 'vatNumber', 'ein', 'businessNumber']) {
      if (readableValue(key, raw[key])) addField(fields, key === 'phone' ? 'phone' : key === 'email' ? 'email' : 'taxNumber', raw[key], { weight: 2 });
    }
    for (const key of ['notes']) if (readableValue(key, raw[key])) addField(fields, 'note', raw[key], { weight: 2 });
    if (Array.isArray(raw.noteLog)) {
      const notes = raw.noteLog.map(row => row && typeof row === 'object' ? (row as Record<string, unknown>).text : undefined).filter((v): v is string => typeof v === 'string' && Boolean(v.trim()));
      if (notes.length) addField(fields, 'note', notes.join(' '), { weight: 2 });
    }
    if (Array.isArray(raw.contacts)) {
      for (const rawContact of raw.contacts) {
        if (!rawContact || typeof rawContact !== 'object') continue;
        const contact = rawContact as Record<string, unknown>;
        const bits = [contact.name, contact.email, contact.phone, contact.role].filter(Boolean);
        if (bits.length) addField(fields, 'contact', bits.join(' '), { weight: 2 });
      }
    }
  }

  // A title is the record's own name/number; the party name is kept in subtitle and searched as a field.
  const info = collection === 'documents' && asTask
    ? { type: 'task', tab: 'tasks' }
    : collection === 'documents'
      ? { type: 'document', recordType: 'document' }
      : RECORD_TYPE[collection] ?? { type: collection };
  const titleBits = asTask
    ? [raw.title, 'task']
    : collection === 'documents'
      ? [raw.name || raw.fileName || raw.title || raw.number || id]
      : [raw.number || raw.invoiceNumber || raw.billNumber || raw.poNumber || raw.name || raw.title || raw.reference || raw.description || id];
  if (!asTask && collection !== 'documents' && (raw.customerName || raw.vendorName || raw.contactName || raw.payee)) {
    titleBits.push(raw.customerName || raw.vendorName || raw.contactName || raw.payee);
  }
  const title = titleBits.filter(Boolean).map(String).join(' · ') || id;
  const subtitle = asTask
    ? [raw.status, raw.due].filter(Boolean).join(' · ')
    : [raw.vendorName || raw.customerName || raw.email || raw.status].filter(Boolean).join(' · ');

  // If the collection has no title field captured yet (e.g. a custom title), add it with title weight.
  if (!fields.some(f => f.weight === 1)) {
    fields.unshift({ key: asTask ? 'title' : collection === 'documents' ? 'name' : 'name', value: title, weight: 1 });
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

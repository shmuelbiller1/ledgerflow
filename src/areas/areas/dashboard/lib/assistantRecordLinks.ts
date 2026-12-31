import { recordHash, type RecordType } from './recordLinks';

/**
 * FLO-11: "show INV-1042", "open the March rent bill". Flo's answer can carry links that open a record.
 * The links are built on the server from what Flo's own record tools returned in this turn (already
 * limited to these books), never from the model's text, so an answer cannot link to another workspace's
 * record or to an address the model made up.
 */
export interface AnswerLink { type: RecordType; id: string; label: string }
/** On the server only: the version the tool read, to check a draft's record against the live books. */
export type FoundLink = AnswerLink & { collection: string };

export const MAX_ANSWER_LINKS = 5;
/** The server gathers more than it shows, so the record the question names is not crowded out. */
export const MAX_FOUND_LINKS = 50;

/**
 * Collections whose screen opens on and highlights the record (useRecordFocus: Sales, Purchases, the
 * journal, recurring schedules, chart of accounts, inventory, projects, and the customer/vendor record pages).
 */
const LINKABLE: Record<string, RecordType> = { invoices: 'invoice', bills: 'bill', transactions: 'transaction', customers: 'customer', vendors: 'vendor', recurring: 'recurring', chartAccounts: 'account', inventory: 'item', projects: 'project', estimates: 'estimate', purchaseOrders: 'purchaseOrder', payments: 'payment', creditNotes: 'creditNote', vendorCredits: 'vendorCredit', fixedAssets: 'asset', loans: 'loan', journalEntries: 'journalEntry', periods: 'period', documents: 'document', reconciliations: 'reconciliation', stockMoves: 'stockMove', budgets: 'budget', taxRates: 'taxRate', leads: 'lead', deals: 'deal' };

const LABEL_FIELDS = ['number', 'invoiceNumber', 'billNumber', 'poNumber', 'assetTag', 'periodId', 'itemName', 'reference', 'name', 'description', 'vendorName', 'customerName', 'contactName', 'lender'];

function label(record: Record<string, unknown>, id: string): string {
  for (const field of LABEL_FIELDS) {
    const value = record[field];
    if (typeof value === 'string' && value.trim()) return value.trim().slice(0, 80);
  }
  return id;
}

function link(collection: unknown, record: unknown): FoundLink | null {
  if (typeof collection !== 'string' || !Object.hasOwn(LINKABLE, collection)) return null;
  if (!record || typeof record !== 'object') return null;
  const r = record as Record<string, unknown>;
  const id = typeof r.id === 'string' ? r.id : '';
  // `new` is reserved for creation links; never turn a found record into a create action.
  if (!id || id === 'new' || id.length > 200) return null;
  return { type: LINKABLE[collection], id, label: label(r, id), collection };
}

/** Links only from scoped record-tool results, including each page of `list_records`. */
export function recordLinksFromTool(tool: string, body: unknown): FoundLink[] {
  if (!body || typeof body !== 'object') return [];
  const b = body as Record<string, unknown>;
  // The day plan is also produced by scoped server reads. Only link the document lists that
  // already have destinations; never infer links from counts, summaries or arbitrary model text.
  if (tool === 'plan_my_day') {
    const groups = [['overdueInvoices', 'oldest', 'invoices'], ['draftInvoices', 'items', 'invoices'], ['billsDueSoon', 'next', 'bills']] as const;
    return groups.flatMap(([group, field, collection]) => {
      const value = b[group];
      if (!value || typeof value !== 'object') return [];
      const items = (value as Record<string, unknown>)[field];
      return Array.isArray(items) ? items.map(record => link(collection, record)).filter((l): l is FoundLink => l !== null) : [];
    });
  }
  if (tool === 'get_record') {
    const one = link(b.collection, b.record);
    return one ? [one] : [];
  }
  if (tool === 'list_records' && Array.isArray(b.records)) {
    return b.records.map(record => link(b.collection, record)).filter((l): l is FoundLink => l !== null);
  }
  if (tool === 'search_records' && Array.isArray(b.matches)) {
    return b.matches.map(m => (m && typeof m === 'object' ? link((m as Record<string, unknown>).collection, (m as Record<string, unknown>).record) : null))
      .filter((l): l is FoundLink => l !== null);
  }
  return [];
}

/** Adds links without repeats, keeping the first `max` (default `MAX_ANSWER_LINKS`). */
export function addAnswerLinks<T extends AnswerLink>(into: T[], more: readonly T[], max = MAX_ANSWER_LINKS): void {
  for (const l of more) {
    if (into.length >= max) return;
    if (!into.some(x => x.type === l.type && x.id === l.id)) into.push(l);
  }
}

/** The browser keeps only well-formed links of a known type from the reply. */
export function safeAnswerLinks(raw: unknown): AnswerLink[] {
  if (!Array.isArray(raw)) return [];
  const out: AnswerLink[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const { type, id, label: text } = item as Record<string, unknown>;
    if (typeof type !== 'string' || !Object.values(LINKABLE).includes(type as RecordType)) continue;
    if (typeof id !== 'string' || !id || id === 'new' || id.length > 200 || typeof text !== 'string') continue;
    addAnswerLinks(out, [{ type: type as RecordType, id, label: text.slice(0, 80) }]);
  }
  return out;
}

export function answerLinkHash(l: AnswerLink): string {
  return `#${recordHash({ type: l.type, id: l.id })}`;
}

/** What the reply carries: only type, id and label. */
export function publicAnswerLinks(links: readonly AnswerLink[]): AnswerLink[] {
  return links.map(({ type, id, label: text }) => ({ type, id, label: text }));
}

/**
 * The records the question names come first ("show INV-1" puts INV-1 before INV-10…INV-14 that a search also
 * found), then the rest in the order found; at most `max`.
 */
export function rankAnswerLinks<T extends AnswerLink>(links: readonly T[], question: string, max = MAX_ANSWER_LINKS): T[] {
  const words = new Set(question.toLowerCase().split(/[^\p{L}\p{N}-]+/u).filter(Boolean));
  const q = question.toLowerCase();
  const named = (l: T) => { const name = l.label.toLowerCase(); return words.has(name) || (name.includes(' ') && q.includes(name)); };
  return [...links.filter(named), ...links.filter(l => !named(l))].slice(0, max);
}

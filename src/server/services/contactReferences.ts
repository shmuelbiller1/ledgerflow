import type { DocumentData } from '../db/firestore';

/**
 * Everywhere a customer or a vendor is named by its id. A merge (contactMergeService.ts) moves every one of these to
 * the contact that is kept, and then whatever else still names the other one (`contactInPlace`), so a field added later is
 * not left behind; what also keeps a contact from being deleted is added here.
 */
export type PartySide = 'customer' | 'vendor';

export interface Reference {
  collection: string;
  path: string[];
  /** the field beside it that holds the contact's name */
  name?: string;
  /** a record that does not keep its contact from being deleted */
  loose?: true;
}

/** Records of the `documents` collection: hours, comments, files and what else names a contact there. */
const FILED: Reference[] = [{ collection: 'documents', path: ['entityId'], loose: true }, { collection: 'documents', path: ['linkedId'], loose: true }];
const RULES: Reference = { collection: 'autoRules', path: ['action', 'contactId'], loose: true };

export const REFERENCES: Record<PartySide, Reference[]> = {
  customer: [
    { collection: 'invoices', path: ['customerId'], name: 'customerName' },
    { collection: 'estimates', path: ['customerId'], name: 'customerName' },
    { collection: 'creditNotes', path: ['customerId'], name: 'customerName' },
    { collection: 'payments', path: ['contactId'], name: 'contactName' },
    { collection: 'payments', path: ['customerId'] },
    { collection: 'paymentAllocations', path: ['partyId'] },
    { collection: 'transactions', path: ['metadata', 'customerId'] },
    { collection: 'transactions', path: ['metadata', 'contactId'] },
    { collection: 'documents', path: ['customerId'] },
    { collection: 'stockMoves', path: ['customerId'] },
    { collection: 'dimensionNodes', path: ['consignment', 'customerId'] },
    RULES, ...FILED,
  ],
  vendor: [
    { collection: 'bills', path: ['vendorId'], name: 'vendorName' },
    { collection: 'vendorCredits', path: ['vendorId'], name: 'vendorName' },
    { collection: 'purchaseOrders', path: ['vendorId'], name: 'vendorName' },
    { collection: 'payments', path: ['contactId'], name: 'contactName' },
    { collection: 'payments', path: ['vendorId'] },
    { collection: 'paymentAllocations', path: ['partyId'] },
    { collection: 'transactions', path: ['metadata', 'vendorId'] },
    { collection: 'transactions', path: ['metadata', 'contactId'] },
    // CA-29: the customer that is the same business keeps its link to the kept vendor
    { collection: 'customers', path: ['linkedVendorId'] },
    { collection: 'documents', path: ['vendorId'] },
    { collection: 'stockMoves', path: ['vendorId'] },
    { collection: 'stockMoves', path: ['ownedBy', 'vendorId'] },
    { collection: 'dimensionNodes', path: ['consignment', 'vendorId'] },
    { collection: 'bills', path: ['metadata', 'consignmentSettlement', 'vendorId'] },
    { collection: 'vendorUploads', path: ['vendorId'], loose: true },
    { collection: 'vendorPortalLinks', path: ['vendorId'], loose: true },
    RULES, ...FILED,
  ],
};

/** Where a repeating schedule names its contact. */
export const SCHEDULED: Record<PartySide, string[][]> = {
  customer: [['invoiceTemplate', 'customerId'], ['estimateTemplate', 'customerId'], ['template', 'customerId']],
  vendor: [['billTemplate', 'vendorId'], ['template', 'vendorId']],
};

const isMap = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isEmpty = (v: unknown) => v === undefined || v === null || v === '' || (Array.isArray(v) && v.length === 0);

/** The same value with one id in the place of another, however deep it stands. */
export function withContact<T>(value: T, from: string, to: string): T {
  if (value === from) return to as T;
  if (Array.isArray(value)) return value.map(v => withContact(v, from, to)) as T;
  if (!isMap(value)) return value;
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, withContact(v, from, to)])) as T;
}

/**
 * A record with the kept contact in the place of the one merged away, wherever it is named, its name beside it too. A
 * customer and a supplier may have the same id (an import gives its own), so a field that says it is the other side's stays.
 */
export function contactInPlace<T>(record: T, side: PartySide, from: string, to: { id: string; name: string }): T {
  const others = side === 'customer' ? /vendor|supplier/i : /customer/i, nameField = `${side}Name`;
  const walk = (value: unknown, field: string): unknown => {
    if (value === from) return others.test(field) ? value : to.id;
    if (Array.isArray(value)) return value.map(v => walk(v, field));
    if (!isMap(value)) return value;
    const out: Record<string, unknown> = {};
    for (const [key, v] of Object.entries(value)) {
      // amounts or notes kept by contact: the kept one's own stand
      if (key !== from || others.test(field)) out[key] = walk(v, key);
      else if (!(to.id in value)) out[to.id] = walk(v, key);
    }
    if (value[`${side}Id`] === from && nameField in value) out[nameField] = to.name;
    return out;
  };
  return walk(record, '') as T;
}

/**
 * The details of two copies of a contact in one: the kept one's own stand, the other fills what is empty, and records
 * kept by id (returns, warranties, notes, custom fields) are all there. A list is the kept one's, unless its entries have ids.
 */
export function detailsOfBoth(keep: DocumentData, other: DocumentData): DocumentData {
  const out: DocumentData = { ...keep };
  for (const [key, theirs] of Object.entries(other)) {
    const own = keep[key];
    if (isEmpty(own)) { if (!isEmpty(theirs)) out[key] = theirs; }
    else if (isMap(own) && isMap(theirs)) out[key] = detailsOfBoth(own, theirs);
    else if (Array.isArray(own) && Array.isArray(theirs)) {
      const ids = new Set(own.map(v => (isMap(v) ? v.id : undefined)).filter(Boolean));
      out[key] = [...own, ...theirs.filter(v => isMap(v) && v.id && !ids.has(v.id))];
    }
  }
  return out;
}

type Listed = { customerIds?: string[] };
/** A customer is on one price list and with one sales rep: the kept contact's own, else the other's. */
export function onOneList<T extends Listed>(lists: readonly T[], keepId: string, mergeId: string): T[] {
  const already = lists.some(l => l.customerIds?.includes(keepId));
  return lists.map(l => (l.customerIds?.includes(mergeId)
    ? { ...l, customerIds: l.customerIds.flatMap(id => (id === mergeId ? (already ? [] : [keepId]) : [id])) } : l));
}

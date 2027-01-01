/**
 * What `record.save` changes, so an outside assistant's connection work limits cover the generic
 * record door too. Pure rules: no database, no framework.
 */
import type { PartnerWorkKind } from '../../../lib/agentPartnerContract';
import { kindIn } from './recordKinds';

/** The work a generic record write actually changes. `record.save` is not a details-only door. */
const RECORD_COLLECTION_WORK: Readonly<Record<string, PartnerWorkKind>> = {
  purchaseOrders: 'purchases', estimates: 'sales', inventory: 'stock', projects: 'projects',
  loans: 'payments', assets: 'entries', taxRates: 'entries',
};

export function recordSaveWorkKinds(input: unknown): readonly PartnerWorkKind[] | undefined {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return undefined;
  const body = input as Record<string, unknown>;
  if (typeof body.collection !== 'string') return undefined;
  if (body.collection !== 'recurring') {
    const kind = RECORD_COLLECTION_WORK[body.collection];
    return kind ? [kind] : undefined;
  }
  const data = body.data && typeof body.data === 'object' && !Array.isArray(body.data)
    ? body.data as Record<string, unknown> : {};
  const kinds = new Set<PartnerWorkKind>();
  if (data.type === 'invoice' || data.type === 'estimate' || data.invoiceTemplate || data.estimateTemplate) kinds.add('sales');
  if (data.type === 'bill' || data.billTemplate) kinds.add('purchases');
  if (data.type === 'entry' || data.template) kinds.add('entries');
  return kinds.size ? [...kinds] : undefined;
}

/** The plain collection a word names when it is unambiguous, and the work kind that collection changes. */
export function recordCollectionForWords(words: string): { collection: string; work: PartnerWorkKind } | undefined {
  const kind = kindIn(words);
  if (kind && kind !== 'recurring') {
    const work = RECORD_COLLECTION_WORK[kind];
    return work ? { collection: kind, work } : undefined;
  }
  if (/\b(estimates?|quotes?)\b/i.test(words)) return { collection: 'estimates', work: 'sales' };
  if (/\b(inventory|stock items?)\b/i.test(words)) return { collection: 'inventory', work: 'stock' };
  if (/\bprojects?\b/i.test(words)) return { collection: 'projects', work: 'projects' };
  return undefined;
}

/** A restricted connection may discover `record.save` only when the words name a collection its work allows. */
export function recordSaveDiscoveryAllowed(words: string, work?: readonly PartnerWorkKind[]): boolean {
  if (!work) return true;
  const recurring = kindIn(words) === 'recurring';
  if (recurring) {
    const kinds: PartnerWorkKind[] = [];
    if (/\b(invoices?|quotes?|estimates?)\b/i.test(words)) kinds.push('sales');
    if (/\bbills?\b/i.test(words)) kinds.push('purchases');
    if (/\b(entr(y|ies)|journals?)\b/i.test(words)) kinds.push('entries');
    return kinds.some(kind => work.includes(kind));
  }
  const found = recordCollectionForWords(words);
  return Boolean(found && work.includes(found.work));
}

/** Whether any plain record collection is within this connection's work at all. */
export function recordSavePossible(work?: readonly PartnerWorkKind[]): boolean {
  if (!work) return true;
  return [...Object.values(RECORD_COLLECTION_WORK), 'sales', 'purchases', 'entries'].some(kind => work.includes(kind as PartnerWorkKind));
}

export function recordSaveRefusal(input: unknown, work?: readonly PartnerWorkKind[]): string | null {
  if (!work) return null;
  const kinds = recordSaveWorkKinds(input);
  // With no input there is no safe collection to authorize. An unclear recurring template is
  // refused too: guessing “details” would let the body choose a more sensitive collection later.
  if (!kinds || kinds.some(kind => !work.includes(kind))) {
    return 'It would change records outside this connection’s permitted work.';
  }
  return null;
}


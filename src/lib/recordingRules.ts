/**
 * #1470 E14/E16/E19 (docs/PLAN.md §21): the one list of what an outside agent may record without asking,
 * shared by outside apps and (later) Flo. It does not know who is asking or which connection it is.
 *
 * A new kind of work is never on these lists by itself. Everything not named here waits for a person.
 */
import { entryOriginOf } from './entryOrigin';
/** Everyday work: on as soon as the owner turns recording alone on. */
export const EVERYDAY_RECORDING_GROUPS = ['sales', 'bills', 'payments', 'bankEntries', 'stock', 'projects', 'details', 'corrections'] as const;
/** Off until the owner turns each one on (E19): new customers and vendors, new accounts in the chart, and rules. */
export const EXTRA_RECORDING_GROUPS = ['parties', 'accounts', 'rules'] as const;
export const RECORDING_GROUPS = [...EVERYDAY_RECORDING_GROUPS, ...EXTRA_RECORDING_GROUPS] as const;
export type RecordingGroup = typeof RECORDING_GROUPS[number];

/** The default when there is no saved choice. */
export const DEFAULT_RECORDING_GROUPS: readonly RecordingGroup[] = EVERYDAY_RECORDING_GROUPS;

/** A saved choice, or the default. Unknown names are dropped, so a stored value never opens a kind that has no switch. */
export function recordingGroupsOf(stored: unknown): readonly RecordingGroup[] {
  return Array.isArray(stored) ? RECORDING_GROUPS.filter(group => stored.includes(group)) : DEFAULT_RECORDING_GROUPS;
}

/** Why a step waits: its kind is switched off, its amount, the day's total, a rule that always asks, or a doubt about it. */
export type RecordingWaitCode = 'kind_off' | 'amount' | 'day_total' | 'rule' | 'unsure';

/** Allowed when the amount is known and inside the owner's limits. */
export const RECORDING_ALLOWED_WITH_AMOUNT = [
  'bill.create', 'invoice.create', 'creditnote.create', 'vendorcredit.create',
  'payment.receive', 'journal.create', 'reconciliations.banklinesplit',
  'bill.spread', 'invoice.spread', 'period.depreciation',
  'inventory.adjust', 'inventory.deliver', 'inventory.return', 'inventory.transfer',
  'inventory.cogs', 'inventory.landedcost', 'estimate.save', 'estimate.convert',
] as const;

/** Allowed without an amount, but only in a group that starts off. */
export const RECORDING_ALLOWED_WHEN_SWITCHED_ON = ['customer.create', 'vendor.create', 'chartaccount.create', 'autorule.create'] as const;

/** Allowed without an amount, named separately. "No amount found" still means ask for every other name. */
export const RECORDING_ALLOWED_WITHOUT_AMOUNT = [
  'time.log', 'tasks.create', 'tasks.status', 'project.create',
  'entrylink.create', 'document.save', 'query.ask', 'query.reply',
] as const;

/**
 * Corrections may record only on what the same connection recorded itself. The target record is read and checked
 * inside the saving transaction, so a person's entry or another app's entry waits for a person.
 */
export const RECORDING_CORRECTION_COMMANDS = [
  'bill.update', 'invoice.update', 'creditnote.update', 'vendorcredit.update',
  'journal.edit', 'journal.recategorize', 'journal.reverse', 'inventory.undodelivery', 'time.update',
] as const;

/** The sentence a person reads when a correction targets work this connection did not record. */
export const CORRECTION_OWN_WORK_WAIT = 'Changing work this connection did not record itself waits for a person';

export type RecordingRule = 'amount' | 'no_amount' | 'correction';

export interface CorrectionApp {
  /** the connection's id (`agentGrants` id), so two connections with one name stay apart */
  appId?: string;
  /** the name the connection showed when it recorded the work, used only when an older origin has no id */
  app?: string;
}

export interface CorrectionTargets {
  /** ledger entries named by their own id */
  entryIds?: string[];
  /** a posted document whose live ledger postings are corrected */
  document?: { collection: 'invoices' | 'bills' | 'creditNotes' | 'vendorCredits'; id: string; metadataKey: string };
  /** the delivery entries of one order and delivery */
  delivery?: { orderId: string; deliveryId: string };
  /** a time entry stored as a document */
  timeEntryId?: string;
}

/** The record(s) a correction touches, from the command name and its input. Null when the command is not a correction. */
export function correctionTargetOf(command: string, input: unknown): CorrectionTargets | null {
  if (!CORRECTION.has(command)) return null;
  const wrapper = objectOf(input) ?? {};
  if (command === 'journal.edit' || command === 'journal.reverse') {
    const id = text(wrapper.id);
    return id ? { entryIds: [id] } : null;
  }
  if (command === 'journal.recategorize') {
    const changes = Array.isArray(wrapper.changes) ? wrapper.changes : [];
    const ids = changes.map(row => text(objectOf(row)?.id)).filter(Boolean);
    return ids.length ? { entryIds: [...new Set(ids)] } : null;
  }
  const documents: Record<string, { collection: 'invoices' | 'bills' | 'creditNotes' | 'vendorCredits'; metadataKey: string }> = {
    'invoice.update': { collection: 'invoices', metadataKey: 'invoiceId' },
    'bill.update': { collection: 'bills', metadataKey: 'billId' },
    'creditnote.update': { collection: 'creditNotes', metadataKey: 'creditNoteId' },
    'vendorcredit.update': { collection: 'vendorCredits', metadataKey: 'vendorCreditId' },
  };
  const doc = documents[command];
  if (doc) {
    const id = text(wrapper.id);
    return id ? { document: { ...doc, id } } : null;
  }
  if (command === 'inventory.undodelivery') {
    const orderId = text(wrapper.orderId); const deliveryId = text(wrapper.deliveryId);
    return orderId && deliveryId ? { delivery: { orderId, deliveryId } } : null;
  }
  if (command === 'time.update') {
    const entryId = text(wrapper.entryId);
    return entryId ? { timeEntryId: entryId } : null;
  }
  return null;
}

/**
 * Why an entry cannot be corrected by this connection, or null when this connection recorded it itself.
 * A person's entry, an unrecorded entry, another app's entry and work a person changed or approved all wait.
 */
export function correctionOriginProblem(entry: {
  entryOrigin?: unknown;
  /** time entries: a person approved it (or moved it from open) */
  approvedBy?: unknown;
  approvedAt?: unknown;
  kind?: unknown;
  status?: unknown;
} | null | undefined, app: CorrectionApp | undefined): string | null {
  if (!entry) return CORRECTION_OWN_WORK_WAIT;
  if (entry.approvedBy || entry.approvedAt) return CORRECTION_OWN_WORK_WAIT;
  if (entry.kind === 'timeEntry' && entry.status !== 'open') return CORRECTION_OWN_WORK_WAIT;
  const origin = entryOriginOf(entry);
  if (!origin || origin.via !== 'app_record') return CORRECTION_OWN_WORK_WAIT;
  const sameConnection = origin.appId
    ? Boolean(app?.appId && origin.appId === app.appId)
    : Boolean(app?.app && origin.app === app.app);
  return sameConnection ? null : CORRECTION_OWN_WORK_WAIT;
}

export const RECORDING_GROUP_OF_COMMAND: Readonly<Record<string, RecordingGroup>> = {
  'invoice.create': 'sales', 'creditnote.create': 'sales', 'estimate.save': 'sales', 'estimate.convert': 'sales',
  'bill.create': 'bills', 'vendorcredit.create': 'bills', 'bill.spread': 'bills', 'invoice.spread': 'sales',
  'payment.receive': 'payments',
  'reconciliations.banklinesplit': 'bankEntries', 'journal.create': 'bankEntries', 'period.depreciation': 'bankEntries',
  'inventory.adjust': 'stock', 'inventory.deliver': 'stock', 'inventory.return': 'stock', 'inventory.transfer': 'stock',
  'inventory.cogs': 'stock', 'inventory.landedcost': 'stock',
  'time.log': 'projects', 'tasks.create': 'projects', 'tasks.status': 'projects', 'project.create': 'projects',
  'entrylink.create': 'details', 'document.save': 'details', 'query.ask': 'details', 'query.reply': 'details',
  'customer.create': 'parties', 'vendor.create': 'parties', 'chartaccount.create': 'accounts', 'autorule.create': 'rules',
  'bill.update': 'corrections', 'invoice.update': 'corrections', 'creditnote.update': 'corrections', 'vendorcredit.update': 'corrections',
  'journal.edit': 'corrections', 'journal.recategorize': 'corrections', 'journal.reverse': 'corrections',
  'inventory.undodelivery': 'corrections', 'time.update': 'corrections',
};

const AMOUNT = new Set<string>(RECORDING_ALLOWED_WITH_AMOUNT);
const NO_AMOUNT = new Set<string>([...RECORDING_ALLOWED_WITHOUT_AMOUNT, ...RECORDING_ALLOWED_WHEN_SWITCHED_ON]);
const CORRECTION = new Set<string>(RECORDING_CORRECTION_COMMANDS);

export function recordingRuleOf(command: string): RecordingRule | null {
  if (AMOUNT.has(command)) return 'amount';
  if (NO_AMOUNT.has(command)) return 'no_amount';
  if (CORRECTION.has(command)) return 'correction';
  return null;
}

export function recordingGroupOf(command: string): RecordingGroup | null {
  return RECORDING_GROUP_OF_COMMAND[command] ?? null;
}

const text = (value: unknown): string => typeof value === 'string' ? value.trim() : '';
const objectOf = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;

/** Name and contact only: anything else about a new customer or vendor, such as bank or tax details, waits for a person. */
const PARTY_FIELDS = new Set(['id', 'workspaceId', 'name', 'email', 'phone', 'address', 'website']);
const isSet = (value: unknown): boolean => value !== undefined && value !== null && value !== '' && value !== false;

export interface RecordingCommandProblem { ok: boolean; reason?: string }

/**
 * Input rules for names whose direction or cash movement depends on the input. The amount is checked later.
 * A bill or invoice that arrives already paid moves cash; a vendor payment pays a bill; both wait.
 */
export function recordingCommandProblem(command: string, input: unknown): RecordingCommandProblem {
  const rule = recordingRuleOf(command);
  if (!rule) return { ok: false, reason: 'This kind of work always waits for a person' };
  const wrapper = objectOf(input) ?? {};
  if (command === 'bill.create' || command === 'invoice.create') {
    const doc = objectOf(wrapper[command === 'bill.create' ? 'bill' : 'invoice']) ?? {};
    const paid = typeof doc.amountPaidCents === 'number' && doc.amountPaidCents > 0;
    if (paid || text(doc.status).toLowerCase() === 'paid') {
      return { ok: false, reason: 'A bill or invoice that is already paid moves cash and waits for a person' };
    }
  }
  if ((command === 'estimate.save' || command === 'document.save') && text(wrapper.id)) {
    return { ok: false, reason: 'Changing existing work waits for a person' };
  }
  if (command === 'customer.create' || command === 'vendor.create') {
    const party = objectOf(wrapper[command === 'customer.create' ? 'customer' : 'vendor']) ?? {};
    if (Object.entries(party).some(([key, value]) => isSet(value) && !PARTY_FIELDS.has(key) && !(key === 'status' && value === 'active'))) {
      return { ok: false, reason: 'A new customer or vendor with more than a name and contact waits for a person' };
    }
  }
  if (command === 'autorule.create') {
    const action = objectOf(objectOf(wrapper.rule)?.action) ?? {};
    if (isSet(action.deleteTransaction) || isSet(action.setAmountCents)) return { ok: false, reason: 'A rule that deletes entries or changes amounts waits for a person' };
  }
  if (command === 'payment.receive') {
    const allocations = Array.isArray(wrapper.allocations) ? wrapper.allocations : [];
    const paysBill = allocations.some(row => text(objectOf(row)?.documentType) === 'bill');
    const vendor = Boolean(text(wrapper.vendorId) || text(wrapper.vendorName));
    const customer = text(wrapper.customerId);
    if (vendor || paysBill || !customer) return { ok: false, reason: 'Paying a vendor always waits for a person; only a payment from a customer may record alone' };
  }
  return { ok: true };
}

/**
 * #1470 E14/E16/E19 (docs/PLAN.md §21): the one list of what an outside agent may record without asking,
 * shared by outside apps and (later) Flo. It does not know who is asking or which connection it is.
 *
 * A new kind of work is never on these lists by itself. Everything not named here waits for a person.
 */
export const RECORDING_GROUPS = ['sales', 'bills', 'payments', 'bankEntries', 'stock', 'projects', 'details'] as const;
export type RecordingGroup = typeof RECORDING_GROUPS[number];

/** The default when a connection has no saved choice: all the everyday groups are on. */
export const DEFAULT_RECORDING_GROUPS: readonly RecordingGroup[] = [...RECORDING_GROUPS];

/** Allowed when the amount is known and inside the owner's limits. */
export const RECORDING_ALLOWED_WITH_AMOUNT = [
  'bill.create', 'invoice.create', 'creditnote.create', 'vendorcredit.create',
  'payment.receive', 'journal.create', 'reconciliations.banklinesplit',
  'bill.spread', 'invoice.spread', 'period.depreciation',
  'inventory.adjust', 'inventory.deliver', 'inventory.return', 'inventory.transfer',
  'inventory.cogs', 'inventory.landedcost', 'estimate.save', 'estimate.convert',
] as const;

/** Allowed without an amount, named separately. "No amount found" still means ask for every other name. */
export const RECORDING_ALLOWED_WITHOUT_AMOUNT = [
  'time.log', 'tasks.create', 'tasks.status', 'project.create',
  'entrylink.create', 'document.save', 'query.ask', 'query.reply',
] as const;

/**
 * Corrections may record only on what the same connection recorded and no person changed since.
 * The own-work check inside the saving transaction is left for the next PR, so these names wait today.
 */
export const RECORDING_CORRECTION_COMMANDS = [
  'bill.update', 'invoice.update', 'creditnote.update', 'vendorcredit.update',
  'journal.edit', 'journal.recategorize', 'journal.reverse', 'inventory.undodelivery', 'time.update',
] as const;

export type RecordingRule = 'amount' | 'no_amount' | 'correction';

export const RECORDING_GROUP_OF_COMMAND: Readonly<Record<string, RecordingGroup>> = {
  'invoice.create': 'sales', 'creditnote.create': 'sales', 'estimate.save': 'sales', 'estimate.convert': 'sales',
  'bill.create': 'bills', 'vendorcredit.create': 'bills', 'bill.spread': 'bills', 'invoice.spread': 'sales',
  'payment.receive': 'payments',
  'reconciliations.banklinesplit': 'bankEntries', 'journal.create': 'bankEntries', 'period.depreciation': 'bankEntries',
  'inventory.adjust': 'stock', 'inventory.deliver': 'stock', 'inventory.return': 'stock', 'inventory.transfer': 'stock',
  'inventory.cogs': 'stock', 'inventory.landedcost': 'stock',
  'time.log': 'projects', 'tasks.create': 'projects', 'tasks.status': 'projects', 'project.create': 'projects',
  'entrylink.create': 'details', 'document.save': 'details', 'query.ask': 'details', 'query.reply': 'details',
  'bill.update': 'bills', 'invoice.update': 'sales', 'creditnote.update': 'sales', 'vendorcredit.update': 'bills',
  'journal.edit': 'bankEntries', 'journal.recategorize': 'bankEntries', 'journal.reverse': 'bankEntries',
  'inventory.undodelivery': 'stock', 'time.update': 'projects',
};

const AMOUNT = new Set<string>(RECORDING_ALLOWED_WITH_AMOUNT);
const NO_AMOUNT = new Set<string>(RECORDING_ALLOWED_WITHOUT_AMOUNT);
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

export interface RecordingCommandProblem { ok: boolean; reason?: string }

/**
 * Input rules for names whose direction or cash movement depends on the input. The amount is checked later.
 * A bill or invoice that arrives already paid moves cash; a vendor payment pays a bill; both wait.
 */
export function recordingCommandProblem(command: string, input: unknown): RecordingCommandProblem {
  const rule = recordingRuleOf(command);
  if (!rule) return { ok: false, reason: 'This kind of work always waits for a person' };
  if (rule === 'correction') return { ok: false, reason: 'Changing work this connection recorded earlier waits for a person until the own-work check is built' };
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
  if (command === 'payment.receive') {
    const allocations = Array.isArray(wrapper.allocations) ? wrapper.allocations : [];
    const paysBill = allocations.some(row => text(objectOf(row)?.documentType) === 'bill');
    const vendor = Boolean(text(wrapper.vendorId) || text(wrapper.vendorName));
    const customer = text(wrapper.customerId);
    if (vendor || paysBill || !customer) return { ok: false, reason: 'Paying a vendor always waits for a person; only a payment from a customer may record alone' };
  }
  return { ok: true };
}

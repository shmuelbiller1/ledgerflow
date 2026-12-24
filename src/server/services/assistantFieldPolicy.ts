/**
 * #1029 / #1319 Phase 4: explicit runtime field policies for the collections that hold people and parties.
 *
 * For these collections the assistant's read tools (both the writer/sandbox tools and the assistant-token API) are
 * an allowlist: a key is returned, filtered, sorted or paged by only when this policy says `'read'`. A key that is
 * missing from the policy is treated exactly like `'hide'`, so a field added to the data later stays hidden until
 * someone reviews it here. A nested object or array of objects is read only through its own nested policy.
 * `src/tests/assistant-field-policy.test.ts` checks every property of the model types (read with the TypeScript
 * checker, nested and inherited ones included) has an explicit decision.
 *
 * Other read collections (invoices, bills, transactions, …) hold book data and stay on the sensitive-key denylist
 * in `sandboxTools.ts`, except their open-ended `metadata`: imports and scans put anything there (a scanned
 * document's whole text, a tax number), so it is read only through `RECORD_METADATA`. Text a person typed (notes,
 * descriptions) is returned as data and is not classified.
 */

import { figureScopeOf } from '../../lib/figureScope';

export type FieldRule = 'read' | 'hide' | { readonly read: FieldPolicy };
export interface FieldPolicy { readonly [field: string]: FieldRule }

const CONTACT_PERSON: FieldPolicy = { name: 'read', email: 'read', phone: 'read', role: 'read' };
const CONTACT_NOTE: FieldPolicy = { id: 'read', text: 'hide', at: 'read', by: 'read' };

export const PERSON_PARTY_POLICIES = {
  employees: {
    id: 'read', uid: 'read', workspaceId: 'read', name: 'read', email: 'read', role: 'read', payFrequency: 'read',
    status: 'read', department: 'read', state: 'read', lastPayDate: 'read', createdAt: 'read', updatedAt: 'read',
    workerType: 'read', ptoHoursPerYear: 'read', ptoOpeningHours: 'read', payType: 'read', timeUid: 'read',
    bankAccountType: 'read',
    // time off taken: the day and hours are scheduling facts; the note can carry a medical reason
    ptoTaken: { read: { date: 'read', hours: 'read', note: 'hide' } },
    // pay, direct deposit and withholding identity
    salaryCents: 'hide', hourlyRateCents: 'hide', preTaxDeductionsCents: 'hide', deductions: 'hide',
    bankRouting: 'hide', bankAccount: 'hide', filingStatus: 'hide', allowances: 'hide', localTaxCode: 'hide',
    // the labels of the pay: an open map of the workspace's own label kinds
    dimensions: 'hide',
  },
  vendors: {
    id: 'read', uid: 'read', workspaceId: 'read', name: 'read', category: 'read', email: 'read', phone: 'read',
    billsExpected: 'read', type: 'read', status: 'read', pipelineStage: 'read', is1099: 'hide', isForeign: 'hide',
    rating: 'read', tags: 'read', balanceCents: 'read', address: 'read', currency: 'read', deliveryMethod: 'read',
    importBatchId: 'read', createdAt: 'read', updatedAt: 'read', paymentTerms: 'read', terms: 'read', website: 'read',
    notes: 'hide',
    contacts: { read: CONTACT_PERSON },
    noteLog: { read: CONTACT_NOTE },
    // banking and tax identity; metadata is open-ended (imports put anything there), so it is not readable
    bankDetails: 'hide', taxId: 'hide', taxNumber: 'hide', metadata: 'hide',
  },
  customers: {
    id: 'read', uid: 'read', workspaceId: 'read', name: 'read', email: 'read', phone: 'read', status: 'read',
    balanceCents: 'read', pipelineStage: 'read', customerSegment: 'read', expectedRevenueCents: 'read',
    probability: 'read', score: 'read', tags: 'read', notes: 'hide', isForeign: 'hide', address: 'read',
    currency: 'read', deliveryMethod: 'read', linkedVendorId: 'read', groupId: 'read', noReminders: 'read',
    noStatements: 'read', importBatchId: 'read', createdAt: 'read', updatedAt: 'read',
    contacts: { read: CONTACT_PERSON },
    noteLog: { read: CONTACT_NOTE },
    // the portal link grants access; metadata is open-ended
    portalToken: 'hide', portalTokenAt: 'hide', portalWorldId: 'hide', metadata: 'hide',
  },
} as const satisfies Record<string, FieldPolicy>;

/** The reviewed keys of `metadata` on a book record: what the entry is, what it belongs to, and a bill's own lines. */
export const RECORD_METADATA: FieldPolicy = {
  type: 'read', memo: 'read', dueDate: 'read', vendorId: 'read', invoiceId: 'read', creditNoteId: 'read', poId: 'read', orderId: 'read',
  locationId: 'read', quantity: 'read', taxState: 'read', cogsPending: 'read', amountPaidCents: 'read', isReversal: 'read',
  reversesTxId: 'read', isIntercompany: 'read', suggestedAccountId: 'read', editedByHuman: 'read',
  lines: { read: { description: 'read', quantity: 'read', rateCents: 'read', amountCents: 'read' } },
};

export type PolicedCollection = keyof typeof PERSON_PARTY_POLICIES;

export function fieldPolicyFor(collection: string): FieldPolicy | null {
  return Object.hasOwn(PERSON_PARTY_POLICIES, collection) ? PERSON_PARTY_POLICIES[collection as PolicedCollection] : null;
}

const isScalar = (value: unknown) => value === null || ['string', 'number', 'boolean'].includes(typeof value);

/** A `'read'` field returns scalars or a list of scalars; an object there was never reviewed and is dropped. */
function readValue(value: unknown): unknown {
  if (isScalar(value)) return value;
  if (Array.isArray(value) && value.every(isScalar)) return value;
  return undefined;
}

function nestedValue(value: unknown, policy: FieldPolicy): unknown {
  if (Array.isArray(value)) return value.filter(item => item && typeof item === 'object' && !Array.isArray(item))
    .map(item => applyFieldPolicy(item as Record<string, unknown>, policy));
  if (value && typeof value === 'object') return applyFieldPolicy(value as Record<string, unknown>, policy);
  return undefined;
}

/** Only the keys the policy reads, at every depth. */
export function applyFieldPolicy(record: Record<string, unknown>, policy: FieldPolicy): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(record)) {
    const rule = Object.hasOwn(policy, key) ? policy[key] : 'hide';
    if (rule === 'hide') continue;
    const kept = rule === 'read' ? readValue(value) : nestedValue(value, rule.read);
    if (kept !== undefined) out[key] = kept;
  }
  return out;
}

/**
 * True when a dotted path ends on a scalar `'read'` field, through nested policies. Filters, sort orders, selected
 * fields and cursors may use only such paths: anything else would answer questions about a hidden value.
 */
export function isReadablePath(path: string, policy: FieldPolicy): boolean {
  const [head, ...rest] = path.split('.');
  const rule = Object.hasOwn(policy, head) ? policy[head] : 'hide';
  if (rule === 'hide') return false;
  if (rule === 'read') return rest.length === 0;
  return rest.length > 0 && isReadablePath(rest.join('.'), rule.read);
}

const BUDGET_ROW: FieldPolicy = { accountId: 'read', accountCode: 'read', accountName: 'read', kind: 'read', budget: 'read', actual: 'read', variance: 'read', percent: 'read' };

/**
 * External response shaping for model-visible tool results. Only the reviewed aggregate fields of
 * reports/explanations reach a model; line text can contain secrets and never enters this shape.
 */
export function shapeAgentToolResult(name: string, body: unknown): unknown {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return body;
  const data = body as Record<string, unknown>;
  // C04: dates, basis and whether drafts are counted; rebuilt field by field, so nothing else rides along
  const scope = figureScopeOf(data);
  const figureScope = scope ? { figureScope: scope } : {};
  if (name === 'run_report') {
    // budget against actual: the account and its figures, nothing else a row may carry later
    if (Array.isArray(data.reportRows)) return { reportRows: nestedValue(data.reportRows, BUDGET_ROW), ...figureScope };
    const figures = Object.fromEntries(['current', '1-30', '31-60', '61-90', '90+', 'total']
      .filter(key => typeof data[key] === 'number').map(key => [key, data[key]]));
    return Object.keys(figures).length ? { ...figures, ...figureScope } : figures;
  }
  if (name === 'explain_number') return typeof data.totalCents === 'number' ? { totalCents: data.totalCents, ...figureScope } : {};
  if (name === 'ask_books') {
    const answer = data.answer && typeof data.answer === 'object' ? data.answer as Record<string, unknown> : null;
    return { question: data.question, today: data.today, reading: data.reading,
      answer: answer && typeof answer.answerCents === 'number' ? { answerCents: answer.answerCents } : null, ...figureScope };
  }
  return body;
}

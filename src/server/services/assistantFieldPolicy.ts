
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
    ptoTaken: { read: { date: 'read', hours: 'read', note: 'hide' } },
    salaryCents: 'hide', hourlyRateCents: 'hide', preTaxDeductionsCents: 'hide', deductions: 'hide',
    bankRouting: 'hide', bankAccount: 'hide', filingStatus: 'hide', allowances: 'hide', localTaxCode: 'hide',
  },
  vendors: {
    id: 'read', uid: 'read', workspaceId: 'read', name: 'read', category: 'read', email: 'read', phone: 'read',
    billsExpected: 'read', type: 'read', status: 'read', pipelineStage: 'read', is1099: 'hide', isForeign: 'hide',
    rating: 'read', tags: 'read', balanceCents: 'read', address: 'read', currency: 'read', deliveryMethod: 'read',
    importBatchId: 'read', createdAt: 'read', updatedAt: 'read', paymentTerms: 'read', terms: 'read', website: 'read',
    notes: 'hide',
    contacts: { read: CONTACT_PERSON },
    noteLog: { read: CONTACT_NOTE },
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
    portalToken: 'hide', portalTokenAt: 'hide', portalWorldId: 'hide', metadata: 'hide',
  },
} as const satisfies Record<string, FieldPolicy>;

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

export function isReadablePath(path: string, policy: FieldPolicy): boolean {
  const [head, ...rest] = path.split('.');
  const rule = Object.hasOwn(policy, head) ? policy[head] : 'hide';
  if (rule === 'hide') return false;
  if (rule === 'read') return rest.length === 0;
  return rest.length > 0 && isReadablePath(rest.join('.'), rule.read);
}

const BUDGET_ROW: FieldPolicy = { accountId: 'read', accountCode: 'read', accountName: 'read', budget: 'read', actual: 'read', variance: 'read', percent: 'read' };

export function shapeAgentToolResult(name: string, body: unknown): unknown {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return body;
  const data = body as Record<string, unknown>;
  const scope = figureScopeOf(data);
  const figureScope = scope ? { figureScope: scope } : {};
  if (name === 'run_report') {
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

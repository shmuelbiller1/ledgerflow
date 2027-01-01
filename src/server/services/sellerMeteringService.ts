/**
 * #1319 seller metering: load a seller's independent books and build a metering preview using the
 * pure rules in `src/lib/sellerBilling.ts`. Path B world values are counted for transparency only.
 * No price is chosen here: every rate comes from the caller's plan. Nothing is charged or sent.
 */
import type { Firestore } from '../db/firestore';
import { BRAND } from '../../config/brand';
import type { Invoice } from '../../types';
import { workspaceMemberIds } from '../../areas/platform/domain/workspaceMembership';
import {
  buildSellerInvoiceDraft,
  computeSellerCharges,
  type SellerChargeLine,
  type SellerMeterWorkspace,
  type SellerRatePlan,
  type SellerUsage,
} from '../../lib/sellerBilling';

export const SELLER_BILLING_RUNS = 'sellerBillingRuns';

export interface SellerMeteringPreviewInput {
  sellerWorkspaceId: string;
  sellerUid: string;
  groupId?: string;
  plan: SellerRatePlan;
  customerId?: string;
  customerName?: string;
  date?: string;
  dueDate?: string;
  currency?: string;
}

export interface SellerMeteringPreview {
  sellerWorkspaceId: string;
  groupId?: string;
  workspaceIds: string[];
  clients: Array<{ id: string; name: string; currency?: string; kind: 'independent_book' | 'path_b_entity'; members: string[] }>;
  usage: SellerUsage;
  lines: SellerChargeLine[];
  subtotalMinor: number;
  currency: string;
  draft: Partial<Invoice>;
  /** The caller supplied the plan's rates; LedgerFlow has not chosen a price or charged anything. */
  ratesSource: 'caller_supplied';
  chargeStatus: 'not_charged';
}

const SELLER_PLAN_CURRENCY = /^[A-Z]{3}$/;

/** Why a seller-supplied rate plan is invalid, or null. No default price is ever filled in. */
export function sellerPlanProblem(plan: unknown): string | null {
  if (!plan || typeof plan !== 'object' || Array.isArray(plan)) return 'A seller rate plan is required';
  const p = plan as Record<string, unknown>;
  if (typeof p.currency !== 'string' || !SELLER_PLAN_CURRENCY.test(p.currency.trim().toUpperCase())) return 'The plan currency must be three letters';
  const nonnegative = (v: unknown) => v === undefined || (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0);
  if (!nonnegative(p.perBookMinor)) return 'perBookMinor must be a whole non-negative minor-unit amount';
  if (!nonnegative(p.perSeatMinor)) return 'perSeatMinor must be a whole non-negative minor-unit amount';
  if (!nonnegative(p.includedSeatsPerBook)) return 'includedSeatsPerBook must be a whole non-negative number';
  if (p.seatBasis !== undefined && p.seatBasis !== 'per_workspace_seat' && p.seatBasis !== 'distinct_person') return 'seatBasis must be per_workspace_seat or distinct_person';
  if (p.taxPercent !== undefined && (typeof p.taxPercent !== 'number' || !Number.isFinite(p.taxPercent) || p.taxPercent < 0 || p.taxPercent > 100)) return 'taxPercent must be between 0 and 100';
  if (p.taxRounding !== undefined && !['half_up', 'half_even', 'down'].includes(String(p.taxRounding))) return 'taxRounding must be half_up, half_even or down';
  if (p.pricesIncludeTax !== undefined && typeof p.pricesIncludeTax !== 'boolean') return 'pricesIncludeTax must be true or false';
  if (p.bookTiers !== undefined) {
    if (!Array.isArray(p.bookTiers) || p.bookTiers.length === 0) return 'bookTiers must be a non-empty list';
    let previous = 0;
    for (const tier of p.bookTiers) {
      if (!tier || typeof tier !== 'object') return 'Each book tier must be an object';
      const t = tier as Record<string, unknown>;
      if (t.upTo !== null && !(typeof t.upTo === 'number' && Number.isSafeInteger(t.upTo) && t.upTo > previous)) return 'Book tier upTo values must increase (or be null for the last tier)';
      if (!nonnegative(t.perBookMinor) || t.perBookMinor === undefined) return 'Each book tier needs a whole non-negative perBookMinor';
      if (t.upTo === null && previous > 0 && p.bookTiers.indexOf(tier) !== p.bookTiers.length - 1) return 'Only the last book tier can be open-ended';
      if (typeof t.upTo === 'number') previous = t.upTo;
    }
    if ((p.bookTiers[p.bookTiers.length - 1] as Record<string, unknown>).upTo !== null) return 'The last book tier must have upTo: null so no book is unpriced';
  }
  if (p.perBookMinor === undefined && !p.bookTiers && p.perSeatMinor === undefined) return `A seller rate plan needs a book price or a seat price; ${BRAND.name} does not choose prices`;
  return null;
}

function activeMembersOf(data: Record<string, unknown>): string[] {
  // The shared rule supplies the creator, current roster, legacy roles and additional owners.
  // Keep the billing domain's older object-shaped entries too, but never use a stale role key
  // beside an explicit roster to add somebody who is not otherwise a member.
  const ids = workspaceMemberIds(data);
  if (Array.isArray(data.members)) {
    for (const member of data.members) {
      if (!member || typeof member !== 'object' || (member as { active?: unknown }).active === false) continue;
      const uid = (member as { uid?: unknown }).uid;
      if (typeof uid === 'string' && uid && !ids.includes(uid)) ids.push(uid);
    }
  }
  return ids;
}

/**
 * Load the seller's billable client books under the seller's own workspace/group scope. A group id
 * alone is never enough: every workspace must be owned by the seller or carry this seller's
 * `provisionedBySeller.sellerWorkspaceId` marker, so a foreign workspace in the group is ignored.
 */
export async function loadSellerWorkspaces(
  db: Firestore,
  input: { sellerWorkspaceId: string; sellerUid: string; groupId?: string },
): Promise<{ workspaces: SellerMeterWorkspace[]; workspaceIds: string[]; clients: SellerMeteringPreview['clients'] }> {
  let ids: string[];
  if (input.groupId) {
    const group = (await db.collection('workspaceGroups').doc(input.groupId).get()).data();
    if (!group || group.ownerUid !== input.sellerUid) throw Object.assign(new Error('Group not found'), { status: 404, code: 'NOT_FOUND' });
    const groupIds = Array.isArray(group.workspaceIds) ? group.workspaceIds as string[] : [];
    if (!groupIds.includes(input.sellerWorkspaceId)) {
      throw Object.assign(new Error('The seller workspace must belong to the group'), { status: 403, code: 'FORBIDDEN' });
    }
    ids = groupIds.filter(id => id !== input.sellerWorkspaceId);
  } else {
    const snap = await db.collection('workspaces').where('provisionedBySeller.sellerWorkspaceId', '==', input.sellerWorkspaceId).get();
    ids = snap.docs.map(d => d.id).filter(id => id !== input.sellerWorkspaceId);
  }
  const workspaces: SellerMeterWorkspace[] = [];
  const clients: SellerMeteringPreview['clients'] = [];
  for (const id of [...new Set(ids)]) {
    const ws = (await db.collection('workspaces').doc(id).get()).data();
    if (!ws) continue;
    const marker = (ws.provisionedBySeller || {}) as Record<string, unknown>;
    const ownedBySeller = ws.uid === input.sellerUid;
    const provisionedBySeller = marker.sellerWorkspaceId === input.sellerWorkspaceId;
    if (!ownedBySeller && !provisionedBySeller) continue;
    const kind: SellerMeterWorkspace['kind'] = marker.kind === 'path_b_entity' ? 'path_b_entity' : 'independent_book';
    let worldValueCount = 0;
    if (kind === 'path_b_entity') {
      const nodes = await db.collection('dimensionNodes').where('workspaceId', '==', id).where('dimensionId', '==', 'world').get();
      worldValueCount = nodes.docs.filter(d => !['archived', 'inactive'].includes(String((d.data() as { status?: unknown }).status || 'active'))).length;
    }
    const members = activeMembersOf(ws);
    workspaces.push({
      id,
      name: String(ws.name || id),
      kind,
      status: ws.status === 'archived' || ws.deletedAt ? 'archived' : 'active',
      ...(typeof ws.currency === 'string' ? { currency: ws.currency } : {}),
      members,
      worldValueCount,
    });
    clients.push({
      id, name: String(ws.name || id), ...(typeof ws.currency === 'string' ? { currency: ws.currency } : {}),
      kind: kind === 'path_b_entity' ? 'path_b_entity' : 'independent_book', members,
    });
  }
  workspaces.sort((a, b) => String(a.name || a.id).localeCompare(String(b.name || b.id)));
  clients.sort((a, b) => a.name.localeCompare(b.name));
  return { workspaces, workspaceIds: workspaces.map(w => w.id), clients };
}

/** Compute usage, charge lines and an unsaved draft in the main invoice model shape. */
export async function previewSellerMetering(db: Firestore, input: SellerMeteringPreviewInput): Promise<SellerMeteringPreview> {
  const plan = input.plan;
  const problem = sellerPlanProblem(plan);
  if (problem) throw Object.assign(new Error(problem), { status: 400, code: 'INVALID_INPUT' });
  const planCurrency = plan.currency.trim().toUpperCase();
  const currency = (input.currency || planCurrency).trim().toUpperCase();
  if (!SELLER_PLAN_CURRENCY.test(currency)) throw Object.assign(new Error('A three-letter invoice currency is required'), { status: 400, code: 'INVALID_INPUT' });
  if (currency !== planCurrency) throw Object.assign(new Error('The seller rate plan currency does not match the invoice currency; no conversion is done'), { status: 400, code: 'INVALID_INPUT' });
  const { workspaces, workspaceIds, clients } = await loadSellerWorkspaces(db, {
    sellerWorkspaceId: input.sellerWorkspaceId, sellerUid: input.sellerUid, ...(input.groupId ? { groupId: input.groupId } : {}),
  });
  const { usage, lines, subtotalMinor } = computeSellerCharges(workspaces, plan);
  const today = new Date().toISOString().slice(0, 10);
  const date = input.date || today;
  const dueDate = input.dueDate || date;
  const draft = lines.length
    ? buildSellerInvoiceDraft({
        workspaces, plan,
        customerId: input.customerId || 'unassigned-customer',
        ...(input.customerName ? { customerName: input.customerName } : {}),
        date, dueDate, currency,
      })
    : {};
  return {
    sellerWorkspaceId: input.sellerWorkspaceId,
    ...(input.groupId ? { groupId: input.groupId } : {}),
    workspaceIds,
    clients,
    usage,
    lines,
    subtotalMinor,
    currency,
    draft,
    ratesSource: 'caller_supplied',
    chargeStatus: 'not_charged',
  };
}


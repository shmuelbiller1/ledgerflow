/** What the deal page's form holds, and how it follows a deal that changes while somebody is typing. */
import type { Deal } from '../model';

export interface DealForm {
  title: string; amountCents: number; closeDate: string; ownerUid: string; stage: string; lostReason: string;
  leadId: string; customerId: string; labels: Record<string, string>;
}

/** The deal's own field behind each form field. */
const DEAL_FIELD = {
  title: 'title', amountCents: 'expectedAmountCents', closeDate: 'expectedCloseDate', ownerUid: 'ownerUid', stage: 'stage',
  lostReason: 'lostReason', leadId: 'leadId', customerId: 'customerId', labels: 'labels',
} as const satisfies Record<keyof DealForm, keyof Deal>;

const sortedLabels = (labels: Record<string, string>) => Object.fromEntries(
  Object.entries(labels || {}).filter(([, value]) => Boolean(value)).sort(([a], [b]) => a.localeCompare(b)));

export const dealFormOf = (deal: Deal): DealForm => ({
  title: deal.title, amountCents: Number(deal.expectedAmountCents) || 0, closeDate: deal.expectedCloseDate, ownerUid: deal.ownerUid,
  stage: deal.stage, lostReason: deal.lostReason || '', leadId: deal.leadId || '', customerId: deal.customerId || '',
  labels: { ...(deal.labels || {}) },
});

const same = (key: keyof DealForm, a: DealForm, b: DealForm): boolean => key === 'labels'
  ? JSON.stringify(sortedLabels(a.labels)) === JSON.stringify(sortedLabels(b.labels))
  : key === 'title' ? a.title.trim() === b.title.trim() : a[key] === b[key];
const FIELDS = Object.keys(DEAL_FIELD) as Array<keyof DealForm>;

/** The fields the person changed and has not saved. The reason counts only while the stage is "lost". */
export function changedFields(form: DealForm, deal: Deal): Array<keyof DealForm> {
  const saved = dealFormOf(deal);
  return FIELDS.filter(key => (key !== 'lostReason' || form.stage === 'lost') && !same(key, form, saved));
}

/**
 * The deal changed (a document was made, a colleague saved): fields the person did not touch show the new value, and what
 * they typed stays. For those `opened` keeps the value they started from, so the server still refuses to write over a
 * colleague's newer change of the same field.
 */
export function followDeal(form: DealForm, opened: Deal, now: Deal): { form: DealForm; opened: Deal } {
  const touched = changedFields(form, opened);
  if (touched.length === 0) return { form: dealFormOf(now), opened: now };
  const fresh = dealFormOf(now);
  const keptForm = Object.fromEntries(touched.map(key => [key, form[key]])) as Partial<DealForm>;
  const keptDeal = Object.fromEntries(touched.map(key => [DEAL_FIELD[key], opened[DEAL_FIELD[key]]]));
  return { form: { ...fresh, ...keptForm }, opened: { ...now, ...keptDeal, updatedAt: opened.updatedAt } };
}

/** What the deal page's form-shaped reading of a deal holds. */
import type { Deal } from '../model';

export interface DealForm {
  title: string; amountCents: number; closeDate: string; ownerUid: string; stage: string; lostReason: string;
  leadId: string; customerId: string; labels: Record<string, string>;
}

export const dealFormOf = (deal: Deal): DealForm => ({
  title: deal.title, amountCents: Number(deal.expectedAmountCents) || 0, closeDate: deal.expectedCloseDate, ownerUid: deal.ownerUid,
  stage: deal.stage, lostReason: deal.lostReason || '', leadId: deal.leadId || '', customerId: deal.customerId || '',
  labels: { ...(deal.labels || {}) },
});

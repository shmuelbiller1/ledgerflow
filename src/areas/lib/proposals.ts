/**
 * A-35 (tracker CC-03): a proposal — an estimate with a cover letter, sections and optional items,
 * sent as one page. This module builds that page's content and its figures; sending it (and the
 * Y-20 signing link on the customer's copy) stays with the existing estimate send path.
 *
 * Money rules: an optional item is priced and shown, but only the required items are the estimate's
 * total — the customer sees what the optional parts would add. Pure.
 */
import { formatDecimal } from './utils';
import { tradeWords } from '../locales/areas/trade-words';

export interface ProposalItem {
  description: string;
  quantity: number;
  unitPriceCents: number;
  amountCents: number;
  /** shown as an add-on, never added to the required total */
  optional?: boolean;
}

export interface ProposalSection {
  id: string;
  title: string;
  body?: string;
  items: ProposalItem[];
}

export interface Proposal {
  estimateId: string;
  customerName?: string;
  title: string;
  coverLetter?: string;
  sections: ProposalSection[];
}

/** Why this proposal cannot be sent, in plain words, or null when it can. */
export function proposalProblem(proposal: Pick<Proposal, 'title' | 'sections'>): string | null {
  if (!String(proposal.title || '').trim()) return tradeWords.t('proposals.giveProposalTitle');
  if (!proposal.sections?.length) return tradeWords.t('proposals.proposalNeedsLeastOneSection');
  for (const section of proposal.sections) {
    if (!String(section.title || '').trim()) return tradeWords.t('proposals.everySectionNeedsTitle');
    if (!section.items?.length) return tradeWords.t('proposals.sectionHasNoItemsWrite', { title: section.title });
    for (const item of section.items) {
      if (!String(item.description || '').trim()) return tradeWords.t('proposals.everyItemNeedsDescription');
      if (!Number.isFinite(item.quantity) || item.quantity <= 0) return tradeWords.t('proposals.itemNeedsQuantityAboveZero', { description: item.description });
    }
  }
  return null;
}

export interface ProposalTotals {
  /** what the required items come to */
  requiredCents: number;
  /** what the optional items would add */
  optionalCents: number;
  /** required + optional, for the sentence the customer sees */
  withOptionalsCents: number;
  requiredItems: number;
  optionalItems: number;
}

export function proposalTotals(sections: ProposalSection[]): ProposalTotals {
  let requiredCents = 0;
  let optionalCents = 0;
  let requiredItems = 0;
  let optionalItems = 0;
  for (const section of sections || []) {
    for (const item of section.items || []) {
      const amount = Math.round(Number(item.quantity) * Number(item.unitPriceCents));
      if (item.optional) { optionalCents += amount; optionalItems += 1; }
      else { requiredCents += amount; requiredItems += 1; }
    }
  }
  return { requiredCents, optionalCents, withOptionalsCents: requiredCents + optionalCents, requiredItems, optionalItems };
}

/** The one page as plain text: title, cover letter, then each section with its items and prices. */
export function proposalText(proposal: Proposal, currency = ''): string {
  const money = (cents: number) => `${formatDecimal(cents, currency)}${currency ? ` ${currency}` : ''}`;
  const lines: string[] = [proposal.title];
  if (proposal.customerName) lines.push(tradeWords.t('proposals.prepared', { customerName: proposal.customerName }));
  if (proposal.coverLetter?.trim()) lines.push('', proposal.coverLetter.trim());
  for (const section of proposal.sections || []) {
    lines.push('', section.title);
    if (section.body?.trim()) lines.push(section.body.trim());
    for (const item of section.items || []) {
      const amount = Math.round(Number(item.quantity) * Number(item.unitPriceCents));
      lines.push(`${item.optional ? tradeWords.t('proposals.optional', { description: item.description }) : item.description} — ${item.quantity} × ${money(item.unitPriceCents)} = ${money(amount)}`);
    }
  }
  const totals = proposalTotals(proposal.sections);
  lines.push('', tradeWords.t('proposals.total', { amount: money(totals.requiredCents) }));
  if (totals.optionalItems) lines.push(tradeWords.t('proposals.optionalItemsWouldAddThem', { amount: money(totals.optionalCents), amount2: money(totals.withOptionalsCents) }));
  return lines.join('\n');
}

/**
 * The sections a proposal starts with, taken from an estimate: one section holding its lines, all
 * required. The owner then splits it up, writes the cover letter and marks items optional.
 */
export function proposalFromEstimate(
  estimate: { id: string; customerName?: string; lines?: Array<{ description: string; quantity: number; unitPriceCents: number; amountCents?: number }> },
): Proposal {
  return {
    estimateId: estimate.id,
    ...(estimate.customerName ? { customerName: estimate.customerName } : {}),
    title: estimate.customerName ? tradeWords.t('proposals.proposalFor', { name: estimate.customerName }) : tradeWords.t('proposals.proposalCustomer'),
    coverLetter: '',
    sections: [{
      id: 'main',
      title: tradeWords.t('proposals.theWork'),
      items: (estimate.lines || []).map(l => ({
        description: l.description, quantity: l.quantity, unitPriceCents: l.unitPriceCents,
        amountCents: l.amountCents ?? Math.round(l.quantity * l.unitPriceCents),
      })),
    }],
  };
}

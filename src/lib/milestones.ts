import { tradeWords } from '../locales/areas/trade-words';
import { tradeShared } from '../locales/areas/trade-shared';
/**
 * Milestone billing (V-09): a schedule kept on a sales order (an accepted estimate), e.g. 30% on
 * signing, 40% halfway, 30% at the end, each with an optional date. Invoicing the next milestone
 * invoices that percentage of the order (K-04) and marks it done. The schedule changes nothing in
 * the books by itself.
 */
export interface Milestone {
  id: string;
  label: string;
  percent: number;
  due?: string;
  invoicedAt?: string;
}

export const MAX_MILESTONES = 20;

export function milestonesProblem(list: Milestone[]): string | null {
  if (list.length > MAX_MILESTONES) return tradeWords.t('milestones.milestonesMost', { maxMilestones: MAX_MILESTONES });
  let total = 0;
  for (const m of list) {
    if (!m.label.trim() || m.label.length > 80) return tradeWords.t('milestones.eachMilestoneNeedsNameUp');
    // currency-fixed: ratio (a milestone's percentage, not money)
    if (!(m.percent > 0) || m.percent > 100 || Math.round(m.percent * 100) / 100 !== m.percent) return tradeShared.t('milestones.percentageAbove0Most100', { label: m.label }); // currency-fixed: ratio (percent)
    if (m.due && !/^\d{4}-\d{2}-\d{2}$/.test(m.due)) return tradeShared.t('milestones.chooseDateNone', { label: m.label });
    total += m.percent;
  }
  // currency-fixed: ratio (percentages, not money)
  if (Math.round(total * 100) > 10000) return tradeWords.t('milestones.milestonesAddUpMost100', { value: Math.round(total * 100) / 100 }); // currency-fixed: ratio (percent)
  return null;
}

/** The first milestone not invoiced yet. */
export const nextMilestone = (list: Milestone[] | undefined) => (list || []).find(m => !m.invoicedAt);

/** Milestones not invoiced whose date has come (for the reminder on the list). */
export const dueMilestones = (list: Milestone[] | undefined, today: string) => (list || []).filter(m => !m.invoicedAt && m.due && m.due <= today);

/** The schedule with one milestone marked as invoiced; one that was marked before keeps its time. */
export const milestoneInvoiced = (list: Milestone[] | undefined, id: string, at: string) => (list || []).map(m => (m.id === id && !m.invoicedAt ? { ...m, invoicedAt: at } : m));

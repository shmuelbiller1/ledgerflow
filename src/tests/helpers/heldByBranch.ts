import type { Company, Row } from './companyJourney';

/** What an account holds per branch at the end of a day, from the entries themselves. */
export async function heldByBranch(c: Company, code: string, until: string): Promise<Record<string, number>> {
  const at: Record<string, number> = {};
  for (const t of await c.rows('transactions')) if (t.status !== 'void' && String(t.date).slice(0, 10) <= until) for (const l of t.lines as Row[]) {
    if (l.accountId === c.account(code)) at[l.dimensions?.location ?? 'none'] = (at[l.dimensions?.location ?? 'none'] || 0) + l.amountCents;
  }
  return Object.fromEntries(Object.entries(at).filter(([, cents]) => cents !== 0));
}

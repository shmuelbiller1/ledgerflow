import type { Transaction } from '../types';
import { entryLabel } from '../areas/reports/domain/entryLabels';
import { takenBackEntries } from '../areas/reports/domain/partyOfEntry';
import { isPostable } from './txFilters';
import { booksWords } from '../locales/areas/books-words';

export interface ComplianceStat { label: string; count: number; status: 'pass' | 'warn' | 'fail' }

/**
 * The checks in the Forensic Auditor's audit log (H-16): posted entries whose lines don't add up to
 * zero in the entry's own currency (L-164), entries without a project, and possible duplicates
 * (same amount, date and party, not counting what was taken back). An entry the program made names its customer or
 * supplier by id, or only in its description: ten equal invoices to ten customers are not nine duplicates.
 */
export function ledgerComplianceStats(transactions: Transaction[]): ComplianceStat[] {
  let unbalancedCount = 0;
  let missingProjectCount = 0;
  const project = entryLabel('project', []);
  const sameSigMap = new Map<string, number>();
  
  const takenBack = takenBackEntries(transactions);

  for (const t of transactions) {
    if (!isPostable(t)) continue;
    
    // balanced in the entry's own currency (each line converted and rounded on its own can be a
    // cent off: +5.5 rounds to 6, -5.5 to -5), the same rule as the server's validator (L-164)
    const lineSum = (t.lines || []).reduce((sum, l) => sum + (l.amountCents || 0), 0);
    if (lineSum !== 0) unbalancedCount++;
    if (!t.projectId && !t.project && !project.codes(t).length) missingProjectCount++;
    
    if (takenBack.has(t.id)) continue;
    const sig = JSON.stringify([t.totalAmountCents, t.currency, t.date, t.payee || t.metadata?.customerId || t.metadata?.vendorId || t.description]);
    sameSigMap.set(sig, (sameSigMap.get(sig) || 0) + 1);
  }
  
  let duplicateCount = 0;
  sameSigMap.forEach(count => { if (count > 1) duplicateCount += (count - 1); });

  const stats: ComplianceStat[] = [
    { label: booksWords.t('forensicChecks.unbalancedJournalEntries'), count: unbalancedCount, status: unbalancedCount === 0 ? 'pass' : 'fail' },
    { label: booksWords.t('forensicChecks.missingProjectClassifications'), count: missingProjectCount, status: missingProjectCount < 5 ? 'pass' : 'warn' },
    { label: booksWords.t('forensicChecks.potentialRedundantEntries'), count: duplicateCount, status: duplicateCount === 0 ? 'pass' : 'warn' },
  ];
  return stats;
}

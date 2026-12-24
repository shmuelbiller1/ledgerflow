import type { ChartAccount } from '../types';
import { isRetainageReceivableAccount, RETAINAGE_RECEIVABLE_KEYS } from './accountUtils';

/**
 * PM-04: the one rule for the Retainage Receivable control account. Invoice posting debits it and a payment that settles
 * the retained part credits it, so both resolve it here (mapping first, then the chart): a payment never picks a
 * different account than the invoice posted to. Undefined when there is none.
 */
export function findRetainageReceivable(accounts: ChartAccount[], mappings: Record<string, string> = {}): { id: string; name: string } | undefined {
  for (const key of RETAINAGE_RECEIVABLE_KEYS) {
    const mapped = mappings[key];
    const acc = mapped ? accounts.find(a => a.id === mapped) : undefined;
    if (acc) return { id: acc.id, name: acc.name };
  }
  const found = accounts.find(isRetainageReceivableAccount);
  return found ? { id: found.id, name: found.name } : undefined;
}

/**
 * EU-C3: make a rule at the moment of deciding. "Always do this for Shell" turns the decision just made — this
 * merchant goes to this account, with these labels — into a bank rule the import, the review list and the server
 * all run (src/areas/banking/domain/bankRules.ts). The merchant is the first real word of the payee or description, so "SHELL 0042"
 * and "Shell 1187 Main St" are the same rule.
 */
import type { AutoRule } from '../types';

const NOISE = new Set(['pos', 'card', 'debit', 'credit', 'purchase', 'payment', 'pmt', 'ach', 'online', 'the', 'www', 'sq', 'tst', 'paypal', 'zelle', 'venmo', 'cheque', 'check', 'transfer', 'google', 'googlepay']);

/** Keep the identifying merchant phrase, not its first token: `PayPal *NETFLIX` becomes `netflix`;
 * generic payment rails alone produce no rule rather than a rule that catches every transfer. */
export function merchantKey(payee?: string, description?: string): string {
  const words = (value: string) => value.toLowerCase().replace(/\*/g, ' ').split(/[^\p{L}\p{M}]+/u)
    .map(w => w.replace(/\p{M}/gu, '')).filter(w => w.length >= 3 && !NOISE.has(w) && !/^\d+$/.test(w));
  const fromPayee = words(payee || '');
  const fromDescription = words(description || '');
  // Prefer a specific payee when it has an identifying phrase; otherwise use the detail that follows
  // a generic processor/cheque descriptor. Keep at most four words to avoid amount/ref tails.
  const chosen = fromPayee.length > 1 ? fromPayee : fromDescription.length ? fromDescription : fromPayee;
  return chosen.slice(0, 4).join(' ');
}

/** The merchant as people read it: "shell" → "Shell". */
export const merchantLabel = (key: string) => key.charAt(0).toLocaleUpperCase() + key.slice(1);

export function ruleFromDecision(input: { payee?: string; description?: string; accountId: string; accountName?: string; labels?: Record<string, string> }): Partial<AutoRule> | null {
  const key = merchantKey(input.payee, input.description);
  if (!key || !input.accountId) return null;
  const labels = Object.fromEntries(Object.entries(input.labels || {}).filter(([k, v]) => k !== 'category' && typeof v === 'string' && v));
  return {
    name: `${merchantLabel(key)} → ${input.accountName || input.accountId}`,
    condition: { descriptionContains: key },
    action: { targetAccountId: input.accountId, ...(input.accountName ? { targetCategory: input.accountName } : {}), ...(Object.keys(labels).length ? { targetDimensions: labels } : {}) },
    confidence: 1,
    isHardened: true,
    isActive: true,
  };
}

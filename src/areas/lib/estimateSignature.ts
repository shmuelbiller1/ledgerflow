import { tradeShared } from '../locales/areas/trade-shared';
/**
 * Signing an estimate online (Y-20): the business sends a private link (`/e/<token>`); the customer
 * reads the estimate, types their full name and ticks "I accept". The server keeps who signed, when,
 * from which address and browser, and the estimate becomes an order (K-04), as if someone in the
 * business had pressed Order. An estimate is signed once; a declined, converted or expired one, or a
 * draft, cannot be.
 */
export const SIGN_TOKEN = /^es_[a-f0-9]{48}$/;
export const MAX_SIGNER_NAME = 120;

export interface EstimateSignature {
  name: string;
  signedAt: string;
  /** the address the page was signed from, and the browser, as evidence */
  ip?: string;
  userAgent?: string;
}

export type SignState = 'open' | 'signed' | 'expired' | 'closed';

/** Whether the estimate can be signed today. */
export function signState(est: { status?: string; orderedAt?: string; signature?: unknown; expiryDate?: string }, today: string): SignState {
  if (est.signature || est.orderedAt) return 'signed';
  if (['draft', 'declined', 'converted', 'expired'].includes(String(est.status))) return 'closed';
  if (est.expiryDate && String(est.expiryDate).slice(0, 10) < today) return 'expired';
  return 'open';
}

/** Whether a quote is past its expiry date; an estimate that became an order is never expired. */
export function isQuoteExpired(est: { status?: string; orderedAt?: string; expiryDate?: string }, today: string): boolean {
  if (est.orderedAt) return false;
  if (est.status === 'expired') return true;
  if (est.status === 'converted' || est.status === 'declined') return false;
  return Boolean(est.expiryDate && String(est.expiryDate).slice(0, 10) < today);
}

/** What the customer sent, checked; null when it is fine. */
export function signatureProblem(input: { name?: unknown; agree?: unknown }): string | null {
  const name = typeof input.name === 'string' ? input.name.trim() : '';
  if (name.length < 2 || name.length > MAX_SIGNER_NAME) return tradeShared.t('estimateSignature.typeYourFullName2', { maxSignerName: MAX_SIGNER_NAME });
  if (!/\p{L}/u.test(name)) return tradeShared.t('estimateSignature.typeYourFullName');
  if (input.agree !== true) return tradeShared.t('estimateSignature.tickIAcceptSign');
  return null;
}

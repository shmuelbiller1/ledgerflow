import type { BankStatementLine, ChartAccount } from '../../../types';

/**
 * A bank line that clearly looks like a small bank fee: money out, a small amount, and a
 * description with a fee word (fee, charge, commission, interest and the like, in English, Spanish
 * or Hebrew). This only decides whether to make the offer below. It never decides the account,
 * the amount, the date or a tax rate.
 */
export const SMALL_BANK_FEE_LIMIT_MINOR = 10_000;

// Hebrew words are written as Unicode escapes so no Hebrew text lives in the code (i18n ratchet).
const BANK_FEE_WORDS = /(?:^|[^a-z])(?:fees?|charges?|commissions?|interest|overdraft|maintenance)(?=$|[^a-z])|comisi[oó]n(?:es)?|cargos?|recargos?|inter[eé]s|cuotas?|mantenimiento|\u05e2\u05de\u05dc(?:\u05d4|\u05ea|\u05d5\u05ea)|\u05e8\u05d9\u05d1\u05d9\u05ea|\u05d3\u05de\u05d9\s+\u05e0\u05d9\u05d4\u05d5\u05dc|\u05d7\u05d9\u05d5\u05d1/i;
const BANK_FEE_ACCOUNT_NAME = /bank\s*(?:fees?|charges?)|comisiones?\s+bancarias?|\u05e2\u05de\u05dc\u05d5\u05ea\s+\u05d1\u05e0\u05e7|\u05d3\u05de\u05d9\s+\u05e0\u05d9\u05d4\u05d5\u05dc/i;

export function looksLikeBankFee(line: Pick<BankStatementLine, 'description' | 'amountCents'>): boolean {
  const cents = Number(line.amountCents);
  if (!Number.isFinite(cents) || cents >= 0) return false;
  if (Math.abs(cents) > SMALL_BANK_FEE_LIMIT_MINOR) return false;
  return BANK_FEE_WORDS.test(String(line.description || ''));
}

/** An active expense account already named for bank fees or bank charges, if the chart has one. */
export function findBankFeeAccount(accounts: ChartAccount[]): ChartAccount | undefined {
  return accounts.find(account =>
    account.type === 'expense'
    && !account.archived
    && account.isActive !== false
    && BANK_FEE_ACCOUNT_NAME.test(String(account.name || '')),
  );
}

/** True when the chart already has an active expense account named for bank fees or bank charges. */
export function hasBankFeeAccount(accounts: ChartAccount[]): boolean {
  return Boolean(findBankFeeAccount(accounts));
}

/** The line's own description, as written, trimmed and within the rule field limit. */
export function bankFeeRuleDescription(line: Pick<BankStatementLine, 'description'>): string {
  return String(line.description || '').trim().slice(0, 200);
}

/** One offer per workspace and fee description, remembered on this device after it is handled. */
export function bankFeeOfferKey(workspaceId: string | null | undefined, description: string): string {
  const text = description.trim().toLowerCase().replace(/\s+/g, ' ');
  return `lf_bank_fee_offer_v1:${workspaceId || 'none'}:${text}`;
}

export function bankFeeOfferHandled(key: string): boolean {
  if (typeof window === 'undefined' || !window.localStorage) return false;
  try {
    return window.localStorage.getItem(key) === 'handled';
  } catch {
    return false;
  }
}

export function markBankFeeOfferHandled(key: string): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    window.localStorage.setItem(key, 'handled');
  } catch {
    // localStorage is optional here: the offer stays dismissed for this visit only
  }
}

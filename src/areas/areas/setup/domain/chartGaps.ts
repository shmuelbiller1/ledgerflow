import type { ChartAccount } from '../../../types';

type ChartRow = Pick<Partial<ChartAccount>, 'name' | 'type'>;

/** An expense account where bank fees can go, whatever the list calls it (Bank Fees, Bank Charges). */
export const hasBankFees = (account: ChartRow) =>
  (account.type === 'expense' || account.type === 'cost_of_goods') && /bank (fees|charges)/i.test(String(account.name || ''));

/** An equity account for what the owner puts in and takes out (Owner Contributions/Draws, Owner's Draws). */
export const hasOwnerDraws = (account: ChartRow) =>
  account.type === 'equity' && /owner('s)? (draws?|contributions?)(\s*[/&]\s*(draws?|contributions?))?/i.test(String(account.name || ''));

export type CommonAccountGap = 'bankFees' | 'ownerDraws';

/** Step 4: common accounts a business usually needs that this chart does not hold. */
export function missingCommonAccounts(accounts: readonly ChartRow[]): CommonAccountGap[] {
  const gaps: CommonAccountGap[] = [];
  if (!accounts.some(hasBankFees)) gaps.push('bankFees');
  if (!accounts.some(hasOwnerDraws)) gaps.push('ownerDraws');
  return gaps;
}

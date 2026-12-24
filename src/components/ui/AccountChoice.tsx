import React from 'react';
import { shouldShowChoice } from '../../lib/singleChoice';

interface Account { id: string; name: string; code?: string }
type Props = Omit<React.SelectHTMLAttributes<HTMLSelectElement>, 'value' | 'onChange' | 'children'> & {
  accounts: readonly Account[];
  value: string;
  onPick: (id: string) => void;
  /** shown in the list when there is no account at all */
  none?: string;
  nameOf?: (account: Account) => string;
};
const codeAndName = (account: Account) => (account.code ? `${account.code} – ${account.name}` : account.name);

/**
 * The account a form uses. With one account there is nothing to choose, so its name stands there as text (EASY-5); with
 * two it is a list again. The text only shows when that account is the one the form really uses: nothing is picked here.
 */
export function AccountChoice({ accounts, value, onPick, none, nameOf = codeAndName, className = '', ...rest }: Props) {
  if (!shouldShowChoice(accounts) && accounts[0]?.id === value) {
    return <output id={rest.id} aria-label={rest['aria-label']} className="flex min-h-11 items-center text-sm font-medium normal-case tracking-normal text-[var(--text)]"><bdi>{nameOf(accounts[0])}</bdi></output>;
  }
  return (
    <select {...rest} value={value} onChange={event => onPick(event.target.value)} className={`input-field ${className}`}>
      {accounts.length === 0 && none !== undefined && <option value="">{none}</option>}
      {accounts.map(account => <option key={account.id} value={account.id}>{nameOf(account)}</option>)}
    </select>
  );
}

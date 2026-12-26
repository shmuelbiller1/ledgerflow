/**
 * One label of the entries in a list: what each entry carries, on any of its lines or a line's shares, and which entries
 * carry a chosen value. A value is known by its code, so its name, its other names and its code are one choice.
 */
import { labelIn, labelKey } from '../../../lib/canonicalLineDimensions';
import { storedLineDimension } from '../../../lib/dimensionUtils';
import { labelValueReader, UNLABELLED } from '../../../lib/labelShares';
import { resolveAccountName } from '../../../lib/utils';
import type { ChartAccount, DimensionNode, Transaction, TransactionLine } from '../../../types';
import { accountKeys, labelTitles } from './labelTitles';

/** "none of them", as this and earlier versions of the lists wrote it */
const NONE = new Set(['', 'Unspecified', UNLABELLED, 'Global']);

export interface FilterChoice { value: string; title: string }
const byTitle = (a: FilterChoice, b: FilterChoice) => a.title.localeCompare(b.title) || a.value.localeCompare(b.value);

export interface EntryLabel {
  /** the codes of the values an entry carries, each once */
  codes: (tx: Transaction) => string[];
  title: (code: string) => string;
  /** the names of the values an entry carries, in one text */
  text: (tx: Transaction) => string;
  /** whether an entry carries one of the chosen values; '' chooses the entries that carry none */
  picks: (chosen: readonly string[]) => (tx: Transaction) => boolean;
  /** every value the entries carry, by name; '' when some carry none */
  choices: (entries: readonly Transaction[]) => FilterChoice[];
}

export function entryLabel(dimensionId: string, nodes: readonly DimensionNode[]): EntryLabel {
  const label = labelKey(dimensionId), read = labelValueReader(label, nodes), titles = labelTitles(nodes);
  const valuesOf = (line: TransactionLine, tx: Transaction): Array<string | null | undefined> => {
    const own = storedLineDimension(line, tx, label);
    const shares = (Array.isArray(line.splitAllocations) ? line.splitAllocations : []).map(share => labelIn(share?.dimensions, label));
    return shares.some(Boolean) ? shares.map(value => value || own) : [own];
  };
  const codes = (tx: Transaction) => [...new Set((tx.lines || []).flatMap(line => valuesOf(line, tx)).filter((value): value is string => Boolean(value) && value !== UNLABELLED).map(read))];
  const title = (code: string) => titles(label, code);
  return {
    codes, title,
    text: tx => codes(tx).map(title).join('; '),
    picks: chosen => {
      const wanted = new Set(chosen.filter(value => !NONE.has(value)).map(read)), none = chosen.some(value => NONE.has(value));
      return tx => { const own = codes(tx); return own.length ? own.some(code => wanted.has(code)) : none; };
    },
    choices: entries => {
      const seen = new Set<string>();
      let none = false;
      for (const tx of entries) { const own = codes(tx); own.forEach(code => seen.add(code)); none ||= !own.length; }
      return [...(none ? [{ value: '', title: '' }] : []), ...[...seen].map(value => ({ value, title: title(value) })).sort(byTitle)];
    },
  };
}

/** Whether an entry has a line on one of the chosen accounts, each given by its id; a name still means every account that has it. */
export function picksAccounts(chosen: readonly string[], accounts: readonly ChartAccount[]): (tx: Pick<Transaction, 'lines'>) => boolean {
  const ids = new Set(accounts.map(account => account.id)), wanted = new Set(chosen), names = new Set(chosen.filter(value => !ids.has(value)));
  return tx => Boolean(tx.lines?.some(line => wanted.has(line.accountId) || (names.size > 0 && names.has(resolveAccountName(accounts as ChartAccount[], line.accountId, line.accountName)))));
}

/** Every account the entries touch, by name; one that is not in the chart by the name its lines keep. */
export function accountChoices(entries: readonly Transaction[], accounts: readonly ChartAccount[]): FilterChoice[] {
  const keys = accountKeys(accounts), known = new Set(accounts.map(account => account.id)), seen = new Map<string, string>();
  for (const tx of entries) for (const line of tx.lines || []) {
    const inChart = known.has(line.accountId), value = inChart ? line.accountId : resolveAccountName(accounts as ChartAccount[], line.accountId, line.accountName);
    if (value && !seen.has(value)) seen.set(value, inChart ? keys.title(keys.of(value, '')) : value);
  }
  return [...seen].map(([value, title]) => ({ value, title })).sort(byTitle);
}

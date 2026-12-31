import type { Customer, DimensionNode, Project, Transaction, Vendor } from '../../../types';
import { entryLabel } from './entryLabels';
import { labelTitles, valuesWithProjects } from './labelTitles';
import { namedParty, type Papers } from './partyOfEntry';

interface Lists extends Omit<Papers, 'customers' | 'vendors'> { customers?: readonly Customer[]; vendors?: readonly Vendor[]; projects?: ReadonlyArray<Pick<Project, 'id' | 'name'>>; dimensionNodes?: readonly DimensionNode[] }
export interface EntryFacts { who: (tx: Transaction) => string; projects: (tx: Transaction) => string[] }

/** What an analysis tool may say about an entry: who it is with and which projects it touches, on any line or share, both by their names of today. */
export function entryFacts(lists: Lists | undefined, entries: readonly Transaction[]): EntryFacts {
  const customer = namedParty('customer', lists, entries), vendor = namedParty('vendor', lists, entries);
  const values = valuesWithProjects(lists?.dimensionNodes ?? [], lists?.projects ?? []);
  const label = entryLabel('project', values), title = labelTitles(values);
  return {
    who: tx => customer(tx) || vendor(tx) || tx.payee?.trim() || '',
    projects: tx => label.codes(tx).map(code => title('project', code) || code),
  };
}

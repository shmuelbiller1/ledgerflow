import { resultShares } from '../../../lib/projectResults';
import { isPostable } from '../../../lib/txFilters';
import type { ChartAccount, DimensionNode, Project, Transaction, Vendor } from '../../../types';
import { jobReader } from '../../work/public';
import { partyOfEntries, partyTitles, type Papers } from './partyOfEntry';

interface Books { transactions: readonly Transaction[]; accounts: readonly ChartAccount[]; nodes: readonly DimensionNode[]; projects: readonly Project[]; homeCurrency: string | undefined }

/**
 * The suppliers of a project and what each cost it: the project's own share of their entries, as the project's cost counts it.
 * A payment adds nothing to the bill it settles. A supplier whose bill names the project is listed also before it costs anything.
 */
export function projectSuppliers(projectId: string, vendors: readonly Vendor[], papers: Papers, { transactions, accounts, nodes, projects, homeCurrency }: Books): Array<{ vendor: Vendor; costCents: number }> {
  const jobs = jobReader(projects, nodes), supplierOf = partyOfEntries('vendor', { ...papers, vendors }, transactions), accountById = new Map(accounts.map(a => [a.id, a]));
  const costs = new Map<string, number>();
  for (const tx of transactions) {
    if (!isPostable(tx)) continue;
    const own = resultShares(tx, accountById, homeCurrency).filter(share => share.kind === 'cost' && jobs.of(share.value)?.id === projectId);
    if (own.length) costs.set(supplierOf(tx), own.reduce((sum, share) => sum + share.cents, costs.get(supplierOf(tx)) ?? 0));
  }
  const titles = partyTitles(vendors);
  const billed = new Set((papers.bills ?? []).flatMap(row => { const bill = row as { projectId?: string; metadata?: { projectId?: string }; vendorId?: string }; return bill.vendorId && (bill.projectId === projectId || bill.metadata?.projectId === projectId) ? [bill.vendorId] : []; }));
  return vendors.flatMap(vendor => {
    const name = titles.get(vendor.id) ?? '', costCents = costs.get(name);
    return costCents !== undefined || billed.has(vendor.id) ? [{ vendor: name && name !== vendor.name.trim() ? { ...vendor, name } : vendor, costCents: costCents ?? 0 }] : [];
  });
}

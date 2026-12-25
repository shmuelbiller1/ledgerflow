/**
 * A-13 + A-178 (CB-08) profitability by project, with budget vs actual cost comparison.
 *
 * Revenue and cost are the posted entries of the period (`resultShares`, the same reading as the profit and loss by
 * project): what was invoiced, less credit notes, without the tax inside a price, plus income posted by an entry; and
 * every cost of sales and expense line, less what was taken back. An invoice that is not in the books yet still counts,
 * from its own lines without their tax, and an item sold with no cost posted counts at quantity × unit cost, marked as
 * an estimate. Unlabelled amounts are one "Unassigned" row.
 *
 * Budget vs actual (A-178): when `projects` are provided, active/completed project records carrying
 * a positive `budgetCents` (whole minor units in the base currency) attach `budgetCents`,
 * `budgetRemainingCents` (`budgetCents - costCents`, negative when over budget), and `budgetUsedPct`
 * (`costCents ÷ budgetCents × 100`, rounded to 2 decimal places). Budgeted projects appear even if
 * nothing has been billed or spent yet in the period, while unbudgeted projects and `Unassigned`
 * never have a budget invented (`null`). Whole cents; read-only; posts nothing.
 */
import type { ChartAccount, DimensionNode, Invoice, Transaction } from '../types';
import { isPostable, isTransactionInDateRange } from './txFilters';
import { resolveDimensionLabel } from './dimensionUtils';
import { resultShares } from './projectResults';
import { INVOICE_IS_ISSUED } from '../server/reports/computeReports';
import { invoiceLineNets, postedCogsByInvoiceLine } from '../server/reports/itemReports';
import { isOpeningBalanceDocument } from './partyOpeningBalance';

export const UNASSIGNED_PROJECT = 'Unassigned';

export interface ProjectBudgetInput {
  id?: string;
  name: string;
  budgetCents?: number;
  status?: string;
}

export interface ProjectProfitabilityRow {
  project: string;
  revenueCents: number;
  /** cost of the invoiced lines (posted cost of goods sold, or the estimate) */
  invoiceCostCents: number;
  /** labelled expenses and cost entries in the period */
  expenseCents: number;
  costCents: number;
  marginCents: number;
  /** margin as a share of revenue; null when there is no revenue (undefined percentage) */
  marginPct: number | null;
  costIsEstimate: boolean;
  /** A-178: allocated project cost budget in base minor units; null when no positive budget is set */
  budgetCents?: number | null;
  /** A-178: budgetCents - costCents (negative when over budget); null when no budget is set */
  budgetRemainingCents?: number | null;
  /** A-178: actual cost as % of budget; null when no budget is set */
  budgetUsedPct?: number | null;
}

export interface ProjectProfitabilityInput {
  invoices: Invoice[];
  transactions: Transaction[];
  accounts: ChartAccount[];
  items?: Array<{ id: string; unitCostCents: number }>;
  projects?: ProjectBudgetInput[];
  dimensionNodes?: DimensionNode[];
  startDate?: string;
  endDate?: string;
  baseCurrency: string;
}

function inRange(date: string | undefined, start?: string, end?: string): boolean {
  if (!date) return false;
  const day = date.slice(0, 10);
  if (start && day < start.slice(0, 10)) return false;
  if (end && day > end.slice(0, 10)) return false;
  return true;
}

const pct = (denom: number, num: number): number | null => (denom === 0 ? null : Math.round((num / denom) * 10000) / 100);

export function computeProjectProfitability(input: ProjectProfitabilityInput): ProjectProfitabilityRow[] {
  const { invoices, transactions, accounts, items = [], projects, dimensionNodes, startDate, endDate, baseCurrency } = input;
  const itemCost = new Map(items.map(i => [i.id, i.unitCostCents]));
  const posted = postedCogsByInvoiceLine(transactions, accounts, baseCurrency);
  type Accum = { project: string; revenueCents: number; invoiceCostCents: number; expenseCents: number; costIsEstimate: boolean };
  const rows = new Map<string, Accum>();

  const projectNameById = new Map<string, string>();
  if (projects) {
    for (const p of projects) {
      const displayName = String(p.name || '').trim();
      if (p.id && displayName) {
        projectNameById.set(p.id.trim().toLowerCase(), displayName);
      }
    }
  }

  const resolveProjectName = (raw: string | undefined): string => {
    const trimmed = String(raw || '').trim();
    if (!trimmed || trimmed === UNASSIGNED_PROJECT) return UNASSIGNED_PROJECT;
    const fromId = projectNameById.get(trimmed.toLowerCase()) || trimmed;
    const resolved = dimensionNodes && dimensionNodes.length > 0
      ? resolveDimensionLabel(dimensionNodes, 'project', fromId)
      : fromId;
    return resolved.trim() || UNASSIGNED_PROJECT;
  };

  const budgetByKey = new Map<string, { displayName: string; budgetCents: number }>();
  if (projects) {
    for (const p of projects) {
      const rawDisplayName = String(p.name || '').trim();
      if (!rawDisplayName || rawDisplayName.toLowerCase() === UNASSIGNED_PROJECT.toLowerCase() || p.status === 'archived') continue;
      const displayName = resolveProjectName(rawDisplayName);
      if (displayName === UNASSIGNED_PROJECT) continue;
      const b = Math.round(Number(p.budgetCents) || 0);
      if (b > 0) {
        const entry = { displayName, budgetCents: (budgetByKey.get(displayName.toLowerCase())?.budgetCents || 0) + b };
        budgetByKey.set(displayName.toLowerCase(), entry);
        budgetByKey.set(rawDisplayName.toLowerCase(), entry);
        if (!rows.has(displayName)) {
          rows.set(displayName, { project: displayName, revenueCents: 0, invoiceCostCents: 0, expenseCents: 0, costIsEstimate: false });
        }
      }
    }
  }

  const rowFor = (rawProject: string) => {
    const resolved = resolveProjectName(rawProject);
    const matched = budgetByKey.get(resolved.toLowerCase());
    const project = matched ? matched.displayName : resolved;
    let r = rows.get(project);
    if (!r) {
      r = { project, revenueCents: 0, invoiceCostCents: 0, expenseCents: 0, costIsEstimate: false };
      rows.set(project, r);
    }
    return r;
  };

  const accountById = new Map(accounts.map(a => [a.id, a]));
  const lineProject = new Map(invoices.flatMap(inv => (inv.items || []).map(l => [`${inv.id}/${l.id}`, l.dimensions?.project?.trim()] as const)));
  /** the project of the invoice line a cost entry was made for, for one that kept no label of its own */
  const entryById = new Map(transactions.map(t => [t.id, t]));
  const soldFor = (tx: Transaction) => {
    // what takes such an entry back takes it from the same project
    const made = entryById.get(String(tx.metadata?.reversesTxId ?? '')) ?? tx;
    return lineProject.get(`${made.metadata?.cogsForInvoiceId}/${made.metadata?.cogsForLineId}`);
  };

  const invoicesInTheBooks = new Set<string>();
  for (const tx of transactions) {
    if (!isPostable(tx)) continue;
    const meta = tx.metadata;
    if (meta?.type === 'invoice-accrual' && typeof meta.invoiceId === 'string') invoicesInTheBooks.add(meta.invoiceId);
    if (!isTransactionInDateRange(tx, startDate, endDate)) continue;
    const ofInvoice = typeof (entryById.get(String(meta?.reversesTxId ?? '')) ?? tx).metadata?.cogsForInvoiceId === 'string';
    for (const share of resultShares(tx, accountById, baseCurrency)) {
      const r = rowFor(share.value === UNASSIGNED_PROJECT && ofInvoice ? soldFor(tx) || share.value : share.value);
      if (share.kind === 'income') r.revenueCents += share.cents;
      else if (ofInvoice) r.invoiceCostCents += share.cents;
      else r.expenseCents += share.cents;
    }
  }

  for (const inv of invoices) {
    if (!INVOICE_IS_ISSUED.has(inv.status) || isOpeningBalanceDocument(inv) || !inRange(inv.date, startDate, endDate)) continue;
    const inTheBooks = invoicesInTheBooks.has(inv.id);
    const net = inTheBooks ? null : invoiceLineNets(inv, baseCurrency);
    // made from an order and posted without a cost: the goods' cost is booked by their delivery, not a second time here
    const byDelivery = inTheBooks && Boolean(inv.metadata?.convertedFromEstimateId);
    (inv.items || []).forEach((line, i) => {
      const r = rowFor(line.dimensions?.project?.trim() || UNASSIGNED_PROJECT);
      if (net) r.revenueCents += net[i];
      if (!line.itemId || byDelivery || posted.has(`${inv.id}/${line.id}`)) return;
      const quantity = Number.isFinite(line.quantity) ? line.quantity : 0;
      const unitCost = line.unitCostCents ?? itemCost.get(line.itemId) ?? 0;
      r.invoiceCostCents += Math.round(quantity * unitCost);
      if (quantity !== 0 && unitCost !== 0) r.costIsEstimate = true;
    });
  }

  return Array.from(rows.values()).map((r): ProjectProfitabilityRow => {
    const costCents = r.invoiceCostCents + r.expenseCents;
    const marginCents = r.revenueCents - costCents;
    if (!projects) {
      return { ...r, costCents, marginCents, marginPct: pct(r.revenueCents, marginCents) };
    }
    const budget = r.project === UNASSIGNED_PROJECT ? null : (budgetByKey.get(r.project.toLowerCase())?.budgetCents ?? null);
    return {
      ...r,
      costCents,
      marginCents,
      marginPct: pct(r.revenueCents, marginCents),
      budgetCents: budget,
      budgetRemainingCents: budget === null ? null : budget - costCents,
      budgetUsedPct: budget === null ? null : pct(budget, costCents),
    };
  }).sort((a, b) =>
    (a.project === UNASSIGNED_PROJECT ? 1 : 0) - (b.project === UNASSIGNED_PROJECT ? 1 : 0)
    || b.revenueCents - a.revenueCents
    || (b.budgetCents ?? 0) - (a.budgetCents ?? 0)
    || a.project.localeCompare(b.project));
}

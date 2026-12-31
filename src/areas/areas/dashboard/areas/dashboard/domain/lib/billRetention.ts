/**
 * A-127: Projects — retention (holdback) tracking on milestone bills (report + metadata tracking).
 *
 * Tracks contractual retention held back from supplier/subcontractor milestone bills
 * (`Bill.metadata.retention = { heldCents, percent?, releaseDate?, releasedAt?, project?, notes? }`).
 *
 * Strict accounting rules:
 * - Whole minor units (`heldCents`), capped at `[0, bill.amountCents]`.
 * - Grouped strictly by currency (`bill.currency`) — currencies are never added together or converted.
 * - Read/metadata tracking only: does NOT alter `Bill.amountCents` or post separate GL entries.
 */
import type { Bill, DimensionNode } from '../types';
import { allocateCents } from './Allocation';
import { resolveDimensionLabel } from './dimensionUtils';
import { tradeWords } from '../locales/areas/trade-words';

export type RetentionState = 'past-due' | 'upcoming' | 'unscheduled' | 'released';

export interface BillRetentionMeta {
  heldCents: number;
  percent?: number;
  releaseDate?: string;
  releasedAt?: string;
  project?: string;
  notes?: string;
}

export interface BillRetentionRow {
  billId: string;
  billNumber: string;
  billDate: string;
  vendorName: string;
  /** every job the bill is for, in the order of its lines */
  project: string;
  /** what is held back for each of them, by the size of its lines; adds up to `heldCents` */
  jobs: Array<{ project: string; heldCents: number }>;
  currency: string;
  grossBillCents: number;
  heldCents: number;
  netPayableBeforeReleaseCents: number;
  percent?: number;
  releaseDate: string;
  releasedAt: string;
  state: RetentionState;
  notes: string;
}

export interface BillRetentionCurrencyTotal {
  currency: string;
  grossCents: number;
  heldOpenCents: number;
  pastDueCents: number;
  releasedCents: number;
}

const IGNORED_BILLS = new Set(['draft', 'void', 'cancelled', 'rejected']);

export function retentionFromBill(bill: Bill): BillRetentionMeta | null {
  const raw = bill.metadata?.retention;
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const heldCents = Math.round(Number(obj.heldCents) || 0);
  if (heldCents <= 0) return null;
  return {
    heldCents,
    ...(Number.isFinite(Number(obj.percent)) && Number(obj.percent) > 0 ? { percent: Number(obj.percent) } : {}),
    ...(typeof obj.releaseDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(obj.releaseDate) ? { releaseDate: obj.releaseDate } : {}),
    ...(typeof obj.releasedAt === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(obj.releasedAt) ? { releasedAt: obj.releasedAt } : {}),
    ...(typeof obj.project === 'string' && obj.project.trim() ? { project: obj.project.trim() } : {}),
    ...(typeof obj.notes === 'string' && obj.notes.trim() ? { notes: obj.notes.trim().slice(0, 240) } : {}),
  };
}

export function retentionInputProblem(input: {
  billAmountCents: number;
  heldCents: number;
  releaseDate?: string;
}): string | null {
  if (!(input.heldCents > 0)) return tradeWords.t('billRetention.enterRetentionHoldbackAmountAbove');
  if (input.heldCents > input.billAmountCents) return tradeWords.t('billRetention.retentionHeldBackCannotExceed');
  if (input.releaseDate && !/^\d{4}-\d{2}-\d{2}$/.test(input.releaseDate)) return tradeWords.t('billRetention.releaseDueDateMustBe');
  return null;
}

const STATE_ORDER: Record<RetentionState, number> = {
  'past-due': 0,
  upcoming: 1,
  unscheduled: 2,
  released: 3,
};

/** The jobs a holdback is for: the one written on it, else the bill's lines' jobs, each with its share by the size of its lines. */
function jobsOf(bill: Bill, meta: BillRetentionMeta, heldCents: number, resolve: (raw: string) => string): BillRetentionRow['jobs'] {
  const own = String(bill.projectId || '').trim() || 'Unassigned';
  const sizes = new Map<string, number>();
  for (const line of meta.project ? [] : bill.splits || []) {
    const project = resolve(line.dimensions?.project?.trim() || own);
    sizes.set(project, (sizes.get(project) || 0) + Math.max(0, Number(line.amountCents) || 0));
  }
  const sized = [...sizes].filter(([, cents]) => cents > 0);
  if (sized.length < 2) return [{ project: sized[0]?.[0] || resolve(meta.project || own), heldCents }];
  const shares = allocateCents(heldCents, sized.map(([, cents]) => cents));
  return sized.map(([project], i) => ({ project, heldCents: shares[i] }));
}

export function computeBillRetentionReport(
  bills: Bill[],
  asOfDate: string,
  defaultCurrency: string,
  dimensionNodes?: DimensionNode[],
  projects?: ReadonlyArray<{ id?: string; name: string }>,
): { rows: BillRetentionRow[]; totalsByCurrency: BillRetentionCurrencyTotal[] } {
  const rows: BillRetentionRow[] = [];
  const projectById = new Map<string, string>();
  for (const p of projects || []) {
    if (p.id && p.name?.trim()) projectById.set(p.id.trim().toLowerCase(), p.name.trim());
  }
  const resolveProject = (raw: string): string => {
    const trimmed = raw.trim();
    if (!trimmed || trimmed === 'Unassigned') return 'Unassigned';
    const byId = projectById.get(trimmed.toLowerCase()) || trimmed;
    return dimensionNodes && dimensionNodes.length > 0
      ? resolveDimensionLabel(dimensionNodes, 'project', byId)
      : byId;
  };

  for (const bill of bills || []) {
    if (IGNORED_BILLS.has(String(bill.status))) continue;
    const meta = retentionFromBill(bill);
    if (!meta) continue;
    const gross = Math.max(0, Math.round(Number(bill.amountCents) || 0));
    const billDate = String(bill.date || bill.issueDate || '').slice(0, 10);
    // on that day there was no such bill yet
    if (billDate > asOfDate) continue;
    const heldCents = Math.min(gross, meta.heldCents);
    const jobs = jobsOf(bill, meta, heldCents, resolveProject);
    const releaseDate = meta.releaseDate || '';
    const releasedAt = meta.releasedAt || '';
    // a holdback paid out later was still held on that day
    const state: RetentionState = releasedAt && releasedAt <= asOfDate
      ? 'released'
      : releaseDate
        ? (releaseDate <= asOfDate ? 'past-due' : 'upcoming')
        : 'unscheduled';

    rows.push({
      billId: bill.id,
      billNumber: String(bill.number || bill.id),
      billDate,
      vendorName: String(bill.vendorName || 'Vendor'),
      project: jobs.map(j => j.project).join(', '),
      jobs,
      currency: String(bill.currency || defaultCurrency).toUpperCase(),
      grossBillCents: gross,
      heldCents,
      netPayableBeforeReleaseCents: gross - heldCents,
      ...(meta.percent !== undefined ? { percent: meta.percent } : {}),
      releaseDate,
      releasedAt,
      state,
      notes: meta.notes || '',
    });
  }

  rows.sort((a, b) =>
    STATE_ORDER[a.state] - STATE_ORDER[b.state]
    || (a.releaseDate || '9999-99-99').localeCompare(b.releaseDate || '9999-99-99')
    || a.vendorName.localeCompare(b.vendorName));

  const totalsMap = new Map<string, BillRetentionCurrencyTotal>();
  for (const r of rows) {
    let t = totalsMap.get(r.currency);
    if (!t) {
      t = { currency: r.currency, grossCents: 0, heldOpenCents: 0, pastDueCents: 0, releasedCents: 0 };
      totalsMap.set(r.currency, t);
    }
    t.grossCents += r.grossBillCents;
    if (r.state === 'released') {
      t.releasedCents += r.heldCents;
    } else {
      t.heldOpenCents += r.heldCents;
      if (r.state === 'past-due') t.pastDueCents += r.heldCents;
    }
  }

  return {
    rows,
    totalsByCurrency: [...totalsMap.values()].sort((a, b) => a.currency.localeCompare(b.currency)),
  };
}

export const BILL_RETENTION_CSV_HEADERS = [
  'Bill', 'Bill date', 'Vendor', 'Project', 'Currency', 'Gross bill (minor units)',
  'Held back (minor units)', 'Before release (minor units)', 'Release due', 'Status', 'Released on', 'Notes',
];

export function billRetentionCsvRows(rows: BillRetentionRow[]): Array<Array<string | number>> {
  return rows.map(r => [
    r.billNumber,
    r.billDate,
    r.vendorName,
    r.jobs.length > 1 ? r.jobs.map(j => `${j.project}: ${j.heldCents}`).join('; ') : r.project,
    r.currency,
    r.grossBillCents,
    r.heldCents,
    r.netPayableBeforeReleaseCents,
    r.releaseDate,
    r.state,
    r.releasedAt,
    r.notes,
  ]);
}

/** Small shared helpers for the CRM screens: stage words, labels, paid reading and money input. */
import { currencyDigits } from '../../../lib/currencyMinorUnits';
import { formatMoney } from '../../../lib/moneyFormat';
import { getLocalDateISO } from '../../../lib/utils';
import { worldAxisId } from '../domain/companyScope';
import { stageLabel } from '../domain/rules';
import { crmStagesOf, type CrmStage, type Deal, type Lead } from '../model';

export type CrmT = (id: never, values?: Record<string, string | number>) => string;

export function stagesWithClosed(workspace: Record<string, unknown> | undefined): CrmStage[] {
  return [...crmStagesOf(workspace), { id: 'won' }, { id: 'lost' }];
}

export function stageTitle(stage: CrmStage, t: (id: string, values?: Record<string, string | number>) => string): string {
  return stageLabel(stage, id => t(`stage${id.charAt(0).toUpperCase()}${id.slice(1)}`));
}

export function memberIds(workspace: Record<string, unknown> | undefined): string[] {
  const members = Array.isArray(workspace?.members) ? workspace.members.map(String) : [];
  const roles = workspace?.roles && typeof workspace.roles === 'object' ? Object.keys(workspace.roles as Record<string, unknown>) : [];
  return [...new Set([...members, ...roles])];
}

export function labelName(axisId: string, valueId: string | undefined, nodes: Array<{ id: string; dimensionId: string; description?: string; status?: string }>): string {
  if (!valueId) return '';
  const node = nodes.find(entry => entry.dimensionId === axisId && entry.id === valueId);
  return node?.description || valueId;
}

export function companyOf(deal: Pick<Deal, 'labels'>, workspace: Record<string, unknown> | undefined, nodes: Array<{ id: string; dimensionId: string; description?: string }>): string {
  const axis = worldAxisId(workspace);
  if (!axis) return '';
  return labelName(axis, deal.labels?.[axis], nodes);
}

export interface PaidReading { paid: boolean; byCurrency: Record<string, { invoicedCents: number; paidCents: number }> }

/** "Paid" is read from the linked invoices only; nothing writes a paid flag onto a deal. */
export function paidReading(deal: Pick<Deal, 'invoiceIds'>, invoices: Array<{ id: string; currency?: string; amountCents?: number; amountPaidCents?: number; status?: string }>): PaidReading {
  const byCurrency: Record<string, { invoicedCents: number; paidCents: number }> = {};
  for (const id of deal.invoiceIds ?? []) {
    const invoice = invoices.find(entry => entry.id === id);
    if (!invoice) continue;
    const currency = String(invoice.currency || '').toUpperCase();
    if (!currency) continue;
    const amount = Number(invoice.amountCents) || 0;
    const paidCents = invoice.amountPaidCents !== undefined ? Number(invoice.amountPaidCents) || 0 : (String(invoice.status || '').toLowerCase() === 'paid' ? amount : 0);
    const bucket = byCurrency[currency] ?? { invoicedCents: 0, paidCents: 0 };
    bucket.invoicedCents += amount;
    bucket.paidCents += paidCents;
    byCurrency[currency] = bucket;
  }
  const buckets = Object.values(byCurrency);
  return { paid: buckets.length > 0 && buckets.every(bucket => bucket.invoicedCents > 0 && bucket.paidCents >= bucket.invoicedCents), byCurrency };
}

export function moneyToCents(text: string, currency: string): number | null {
  const value = Number(String(text).trim());
  if (!Number.isFinite(value) || value < 0) return null;
  const cents = Math.round(value * 10 ** currencyDigits(currency));
  return Number.isSafeInteger(cents) ? cents : null;
}

export function centsToMoney(cents: number, currency: string): string {
  return String(Math.round(cents) / 10 ** currencyDigits(currency));
}

export function monthOffset(offset: number): string {
  const [year, month] = getLocalDateISO().split('-').map(Number);
  const total = year * 12 + (month - 1) + offset;
  return `${Math.floor(total / 12)}-${String((total % 12) + 1).padStart(2, '0')}`;
}

export function expectedText(t: (id: string, values?: Record<string, string | number>) => string, cents: number, currency: string): string {
  return `${t('expected')} ${formatMoney(cents, currency)}`;
}

export type { Lead };

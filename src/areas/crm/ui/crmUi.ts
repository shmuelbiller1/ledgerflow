/** Small shared helpers for the CRM screens: stage words, labels, paid reading and money input. */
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
  return stageLabel(stage, id => id === 'won' || id === 'lost' ? t(id) : t(`stage${id.charAt(0).toUpperCase()}${id.slice(1)}`));
}

export interface CrmPerson { uid: string; name: string; email?: string }

/** The name or email of a person in this workspace, never only the raw uid when known. */
export function personLabel(people: CrmPerson[] | undefined, uid: string): string {
  const person = (people || []).find(entry => entry.uid === uid);
  return person ? (person.name || person.email || uid) : uid;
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

export { paidInList, paidReading, paidSummary, isLivePaidInvoice, type PaidReading } from '../domain/paid';

export function monthOffset(offset: number): string {
  const [year, month] = getLocalDateISO().split('-').map(Number);
  const total = year * 12 + (month - 1) + offset;
  return `${Math.floor(total / 12)}-${String((total % 12) + 1).padStart(2, '0')}`;
}

export function expectedText(t: (id: string, values?: Record<string, string | number>) => string, cents: number, currency: string): string {
  return `${t('expected')} ${formatMoney(cents, currency)}`;
}

const DOC_STATUS_KEYS: Record<string, string> = {
  draft: 'docStatusDraft', sent: 'docStatusSent', accepted: 'docStatusAccepted', declined: 'docStatusDeclined',
  expired: 'docStatusExpired', converted: 'docStatusConverted', open: 'docStatusOpen', paid: 'docStatusPaid',
  partially_paid: 'docStatusPartiallyPaid', void: 'docStatusVoid', overdue: 'docStatusOverdue',
  cancelled: 'docStatusCancelled', rejected: 'docStatusRejected',
};

/** A linked estimate's or invoice's status in the reader's words, never raw English. */
export function docStatusLabel(t: (id: never) => string, status: unknown): string {
  const raw = String(status || '').trim().toLowerCase();
  const key = DOC_STATUS_KEYS[raw];
  return key ? t(key as never) : String(status || '');
}

export type { Lead };

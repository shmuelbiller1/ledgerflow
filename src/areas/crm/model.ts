/**
 * CRM data: leads, deals and the workspace's open stages (docs/design/CRM.md).
 *
 * A lead is not a customer. A deal is not money: it posts nothing. `won` is a stage a person
 * chooses; `paid` is read from linked invoices. Expected amounts are always shown as expected.
 */

export interface Lead {
  id: string;
  uid: string;
  workspaceId: string;
  name: string;
  companyName?: string;
  email?: string;
  phone?: string;
  taxNumber?: string;
  source?: string;
  ownerUid?: string;
  notes?: string;
  convertedCustomerId?: string;
  metadata?: Record<string, unknown>;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface Deal {
  id: string;
  uid: string;
  workspaceId: string;
  title: string;
  leadId?: string | null;
  customerId?: string | null;
  expectedAmountCents: number;
  currency: string;
  expectedCloseDate: string;
  stage: string;
  ownerUid: string;
  lostReason?: string;
  labels: Record<string, string>;
  estimateIds?: string[];
  invoiceIds?: string[];
  closedAt?: string;
  closedBy?: string;
  metadata?: Record<string, unknown>;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface CrmStage {
  id: string;
  /** Absent for a built-in stage: each language shows its own words. */
  name?: string;
}

export interface CrmStagesSetting {
  stages: CrmStage[];
}

/** Built-in open stages, used when the workspace has no saved list. */
export const DEFAULT_CRM_STAGES: readonly CrmStage[] = [
  { id: 'new' },
  { id: 'qualified' },
  { id: 'proposal' },
];

export const CLOSED_STAGES = ['won', 'lost'] as const;
export type ClosedStage = (typeof CLOSED_STAGES)[number];
export const MAX_OPEN_STAGES = 12;
export const MAX_STAGE_NAME = 40;
export const STAGE_ID_PATTERN = /^[a-z0-9-]{1,40}$/;
export const RESERVED_STAGE_WORDS = ['won', 'lost'];

export function crmStagesOf(workspace: Record<string, unknown> | null | undefined): CrmStage[] {
  const raw = (workspace?.crmStages as { stages?: unknown } | undefined)?.stages;
  if (!Array.isArray(raw)) return DEFAULT_CRM_STAGES.map(stage => ({ ...stage }));
  const stages = raw.filter((item): item is CrmStage => Boolean(item) && typeof item === 'object'
    && typeof (item as CrmStage).id === 'string' && (item as CrmStage).id.trim() !== '');
  return stages.length > 0 ? stages.map(stage => ({ id: stage.id, ...(stage.name ? { name: stage.name } : {}) })) : DEFAULT_CRM_STAGES.map(stage => ({ ...stage }));
}

export function isClosedStage(stage: string): stage is ClosedStage {
  return stage === 'won' || stage === 'lost';
}

/** True when the day text is a real calendar day (rejects 2026-02-31 and other look-alikes). */
export function isRealDay(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

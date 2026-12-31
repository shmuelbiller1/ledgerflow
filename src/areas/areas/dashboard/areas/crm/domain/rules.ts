/**
 * Rules for leads, deals and stages that do not need the database (docs/design/CRM.md).
 * Commands call these before they write; screens and tests read the same answers.
 */
import { MAX_OPEN_STAGES, MAX_STAGE_NAME, RESERVED_STAGE_WORDS, STAGE_ID_PATTERN, isRealDay, type CrmStage, type Lead } from '../model';
import { worldAxisId } from './companyScope';

export const normalizeEmail = (value: unknown): string => String(value ?? '').trim().toLowerCase();
export const normalizeDigits = (value: unknown): string => String(value ?? '').replace(/\D/g, '');
export const normalizeName = (value: unknown): string => String(value ?? '').trim();

export interface LeadWarning {
  type: 'lead' | 'customer';
  id: string;
  name: string;
  matchedOn: 'email' | 'phone' | 'taxNumber';
}

interface KnownParty { id: string; name?: unknown; companyName?: unknown; email?: unknown; phone?: unknown; taxNumber?: unknown }

/**
 * A duplicate is a warning, never a block (docs/design/CRM.md §3). The same email, the digits of a
 * phone, or the digits of a tax number, in another lead or a customer of this workspace.
 */
export function leadDuplicateWarnings(input: { email?: string; phone?: string; taxNumber?: string }, leads: readonly KnownParty[], customers: readonly KnownParty[], exceptLeadId?: string): LeadWarning[] {
  const email = normalizeEmail(input.email);
  const phone = normalizeDigits(input.phone);
  const tax = normalizeDigits(input.taxNumber);
  if (!email && !phone && !tax) return [];
  const warnings: LeadWarning[] = [];
  const seen = new Set<string>();
  const check = (type: 'lead' | 'customer', party: KnownParty) => {
    if (type === 'lead' && party.id === exceptLeadId) return;
    const pairs: Array<['email' | 'phone' | 'taxNumber', boolean]> = [
      ['email', Boolean(email) && normalizeEmail(party.email) === email],
      ['phone', Boolean(phone) && normalizeDigits(party.phone) === phone],
      ['taxNumber', Boolean(tax) && normalizeDigits(party.taxNumber) === tax],
    ];
    for (const [matchedOn, hit] of pairs) {
      if (!hit) continue;
      const key = `${type}:${party.id}:${matchedOn}`;
      if (seen.has(key)) continue;
      seen.add(key);
      warnings.push({ type, id: party.id, name: String(party.name || party.companyName || party.id), matchedOn });
    }
  };
  for (const lead of leads) check('lead', lead);
  for (const customer of customers) check('customer', customer);
  return warnings;
}

/** Stage list check: ids, names, reserved words and count. `null` when the list is fine. */
export function stagesProblem(raw: unknown): string | null {
  if (!Array.isArray(raw)) return 'Send the list of open stages.';
  if (raw.length < 1) return 'Keep at least one open stage.';
  if (raw.length > MAX_OPEN_STAGES) return `Use at most ${MAX_OPEN_STAGES} open stages. Won and lost always exist and do not count.`;
  const ids = new Set<string>();
  const names = new Set<string>();
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return 'Each stage needs an id.';
    const stage = item as Record<string, unknown>;
    const allowed = new Set(['id', 'name']);
    if (Object.keys(stage).some(key => !allowed.has(key))) return 'A stage holds only an id and a name.';
    const id = typeof stage.id === 'string' ? stage.id.trim() : '';
    if (!STAGE_ID_PATTERN.test(id)) return 'A stage id uses lowercase letters, digits and dashes, up to 40 characters.';
    if (RESERVED_STAGE_WORDS.includes(id)) return 'Won and lost always exist, and cannot be open stages.';
    if (ids.has(id)) return `The stage id "${id}" appears twice.`;
    ids.add(id);
    if (stage.name !== undefined) {
      const name = typeof stage.name === 'string' ? stage.name.trim() : '';
      if (!name || name.length > MAX_STAGE_NAME) return `A stage name is 1 to ${MAX_STAGE_NAME} characters.`;
      const lower = name.toLowerCase();
      if (RESERVED_STAGE_WORDS.includes(lower)) return 'Won and lost always exist, and cannot be open stages.';
      if (names.has(lower)) return `The stage name "${name}" appears twice.`;
      names.add(lower);
    }
  }
  return null;
}

/** Open stage ids a deal may use, from the workspace's saved list. */
export function openStageIds(stages: readonly CrmStage[]): string[] {
  return stages.map(stage => stage.id);
}

export function stageAllowed(stage: string, stages: readonly CrmStage[]): boolean {
  return stage === 'won' || stage === 'lost' || stages.some(entry => entry.id === stage);
}

/** Stage names cannot be `won` or `lost` when a workspace saves them; this also guards a saved bad row. */
export function stageExistsInList(stages: readonly CrmStage[], stage: string): boolean {
  return stageAllowed(stage, stages);
}

export interface AxisValue { id: string; dimensionId: string; description?: string; status?: string }

/**
 * Labels are `{ axisId: valueId }`. Every axis must exist in the workspace, every value must exist
 * and be active in that axis. With a world axis present, the deal must carry exactly one of its
 * values: a company is one of the labels, never a customer row.
 */
export function labelsProblem(labels: Record<string, string>, workspace: Record<string, unknown>, nodes: readonly AxisValue[]): string | null {
  const dims = Array.isArray(workspace.dimensions) ? workspace.dimensions.filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object') : [];
  const axisIds = new Set(dims.map(dim => String(dim.id || '')));
  for (const [axisId, valueId] of Object.entries(labels)) {
    if (!axisIds.has(axisId)) return `The label axis "${axisId}" is not in this workspace.`;
    const node = nodes.find(entry => entry.dimensionId === axisId && entry.id === valueId);
    if (!node || node.status === 'archived') return `The value "${valueId}" is not an active value of "${axisId}".`;
  }
  const world = worldAxisId(workspace);
  if (world && !labels[world]) return 'Choose the company label on this deal.';
  return null;
}

/** A real day within a wide, sane range. */
export function closeDayProblem(day: string): string | null {
  return isRealDay(day) ? null : 'Use a real date as YYYY-MM-DD for the expected close date.';
}

/** Human label for a built-in stage; custom stages show the name typed when they were saved. */
export const BUILT_IN_STAGE_TEXT: Readonly<Record<string, string>> = {
  new: 'New',
  qualified: 'Qualified',
  proposal: 'Proposal',
  won: 'Won',
  lost: 'Lost',
};

export function stageLabel(stage: Pick<CrmStage, 'id' | 'name'>, translate: (id: 'new' | 'qualified' | 'proposal' | 'won' | 'lost') => string): string {
  if (stage.name) return stage.name;
  return Object.prototype.hasOwnProperty.call(BUILT_IN_STAGE_TEXT, stage.id)
    ? translate(stage.id as 'new' | 'qualified' | 'proposal' | 'won' | 'lost')
    : stage.id;
}

export type { Lead };

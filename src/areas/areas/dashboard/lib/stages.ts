import { recordShared } from '../locales/areas/record-shared';
/**
 * Custom status workflows (BG-06): a workspace's own stages for invoices and bills, e.g. bills
 * "Received → Checked → Ready to pay", shown and changed on each record's row. A stage is the
 * team's own progress mark: it never changes the document's status, the books or what is paid.
 * Kept with the workspace's documents (kinds "stageSets" and "recordStage"), written by the server
 * only (src/server/services/stageService.ts).
 */
export type StageKind = 'invoice' | 'bill';
export const STAGE_KINDS: StageKind[] = ['invoice', 'bill'];
export const MAX_STAGES = 12;

export type StageSets = Partial<Record<StageKind, string[]>>;

export function stagesProblem(sets: unknown): string | null {
  if (!sets || typeof sets !== 'object') return recordShared.t('stages.nameStages');
  for (const [kind, list] of Object.entries(sets as Record<string, unknown>)) {
    if (!STAGE_KINDS.includes(kind as StageKind)) return recordShared.t('stages.stagesInvoicesBills');
    if (!Array.isArray(list) || list.length > MAX_STAGES) return recordShared.t('stages.stagesMost', { maxStages: MAX_STAGES });
    const seen = new Set<string>();
    for (const s of list) {
      if (typeof s !== 'string' || !s.trim() || s.length > 40) return recordShared.t('stages.eachStageNeedsNameUp');
      const k = s.trim().toLocaleLowerCase();
      if (seen.has(k)) return recordShared.t('stages.thereTwice', { s: s.trim() });
      seen.add(k);
    }
  }
  return null;
}

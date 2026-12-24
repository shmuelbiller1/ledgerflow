import { booksWords } from '../locales/areas/books-words';
import { booksShared } from '../locales/areas/books-shared';
/**
 * A checklist per client (BD-10): the accountant's own month-end steps for one workspace ("Get the
 * payroll report from the client", "File the VAT return" at each quarter end), shown on Month-End
 * Close below the built-in checks. Each step due that month needs a sign-off, like a built-in item
 * that needs attention, before the month is ready to close. Owners and accountants keep the list
 * (saved by the server on the workspace); sign-offs are kept per month with the others (`step:<id>`).
 */
export type CloseStepFrequency = 'monthly' | 'quarterly' | 'yearly';

export interface CloseStep {
  id: string;
  title: string;
  frequency: CloseStepFrequency;
}

export const MAX_CLOSE_STEPS = 30;
export const STEP_PREFIX = 'step:';
export const STEP_ID = /^cs_[a-z0-9]{6,20}$/;

export const FREQUENCY_LABEL: Record<CloseStepFrequency, string> = {
  get monthly() { return booksShared.t('closeSteps.everyMonth'); },
  get quarterly() { return booksShared.t('closeSteps.eachQuarterEnd'); },
  get yearly() { return booksShared.t('closeSteps.yearEnd'); },
};

const FREQUENCIES = new Set<string>(Object.keys(FREQUENCY_LABEL));

/** What is wrong with a list of steps someone wants to save, or null. Ids may be missing (new steps). */
export function closeStepsProblem(steps: unknown): string | null {
  if (!Array.isArray(steps)) return booksShared.t('closeSteps.stepsMustBeList');
  if (steps.length > MAX_CLOSE_STEPS) return booksShared.t('closeSteps.mostSteps', { maxCloseSteps: MAX_CLOSE_STEPS });
  const titles = new Set<string>();
  const ids = new Set<string>();
  for (const raw of steps) {
    const step = (raw || {}) as Partial<CloseStep>;
    const title = typeof step.title === 'string' ? step.title.trim() : '';
    if (title.length < 2 || title.length > 120) return booksShared.t('closeSteps.eachStepNeedsName2');
    if (!FREQUENCIES.has(String(step.frequency))) return booksShared.t('closeSteps.sayHowOftenDue', { title });
    const key = title.toLocaleLowerCase();
    if (titles.has(key)) return booksShared.t('closeSteps.listTwice', { title });
    titles.add(key);
    if (step.id !== undefined) {
      if (typeof step.id !== 'string' || !STEP_ID.test(step.id) || ids.has(step.id)) return booksShared.t('closeSteps.stepHasBadId');
      ids.add(step.id);
    }
  }
  return null;
}

/** The months a step is due: every month, the last month of each fiscal quarter, or of the fiscal year. */
export function stepDue(step: Pick<CloseStep, 'frequency'>, month: string, fiscalYearStartMonth = 1): boolean {
  if (step.frequency === 'monthly') return true;
  const start = Math.min(Math.max(Math.trunc(fiscalYearStartMonth) || 1, 1), 12);
  const position = (Number(month.slice(5, 7)) - start + 12) % 12; // 0 = first month of the fiscal year
  return step.frequency === 'quarterly' ? position % 3 === 2 : position === 11;
}

export interface CloseStepItem {
  id: string;
  stepId: string;
  title: string;
  status: 'attention';
  detail: string;
  count: 0;
}

/** The steps due in the month, as checklist items that need a sign-off. */
export function closeStepItems(steps: CloseStep[] | undefined, month: string, fiscalYearStartMonth = 1): CloseStepItem[] {
  return (steps || []).filter(s => stepDue(s, month, fiscalYearStartMonth)).map(s => ({
    id: `${STEP_PREFIX}${s.id}`, stepId: s.id, title: s.title, status: 'attention' as const, count: 0 as const,
    detail: booksWords.t('closeSteps.clientsOwnStepSignOff', { frequencyLabel: FREQUENCY_LABEL[s.frequency].toLowerCase() }),
  }));
}

import { monthCloseState, type PeriodLockSettings } from '../../../lib/periodLock';

/**
 * Step 21: the Month-End Close reminder for the Overview. The newest ended month (the one before
 * the current month) is still open to close — or only soft closed — so the close screen is part of
 * the normal monthly path, not only behind Show all tools. Reading only: it changes nothing.
 */
export interface CloseMonthPrompt {
  /** YYYY-MM of the newest ended month */
  month: string;
  state: 'open' | 'soft' | 'partly-open';
}

export function closeMonthPrompt(today: string, workspace: PeriodLockSettings | null | undefined): CloseMonthPrompt | null {
  if (!workspace) return null;
  const [year, month, day] = (today || '').split('-').map(Number);
  if (!year || !month || !day) return null;
  const lastMonth = month === 1 ? `${year - 1}-12` : `${year}-${String(month - 1).padStart(2, '0')}`;
  const state = monthCloseState(lastMonth, workspace);
  if (state === 'hard') return null;
  return { month: lastMonth, state };
}

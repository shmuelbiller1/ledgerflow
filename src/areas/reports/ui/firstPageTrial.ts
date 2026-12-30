/** Per-tab flag for the trial first page under Reports → My pages. UI state only; never figures or secrets. */
const KEY = 'ledgerflow:first-page-open';

export function firstPageTrialOpen(): boolean {
  try {
    return sessionStorage.getItem(KEY) === '1';
  } catch {
    // storage blocked: treat as closed (deliberate ignore; the trial card still opens in memory)
    return false;
  }
}

export function setFirstPageTrialOpen(open: boolean): void {
  try {
    if (open) sessionStorage.setItem(KEY, '1');
    else sessionStorage.removeItem(KEY);
  } catch {
    // storage blocked: the open state still works for this screen (deliberate ignore)
  }
}

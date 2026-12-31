/** Per-tab flag for the trial first page under Reports → My pages. UI state only; never figures or secrets. */
const KEY = 'ledgerflow:first-page-open';
let memoryOpen = false;
const listeners = new Set<() => void>();

export function firstPageTrialOpen(): boolean {
  try {
    return sessionStorage.getItem(KEY) === '1';
  } catch {
    // storage blocked: fall back to this tab's memory (the trial card still opens and closes)
    return memoryOpen;
  }
}

export function subscribeFirstPageTrial(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function setFirstPageTrialOpen(open: boolean): void {
  memoryOpen = open;
  try {
    if (open) sessionStorage.setItem(KEY, '1');
    else sessionStorage.removeItem(KEY);
  } catch {
    // storage blocked: the open state still works for this screen (deliberate ignore)
  }
  for (const listener of listeners) listener();
}

/** Per-tab flag for the trial first page under Reports → My pages. UI state only; never figures or secrets. */
const KEY = 'lf:first';
const listeners = new Set<() => void>();

export const firstPageTrialOpen = (): boolean => sessionStorage.getItem(KEY) === '1';

export const subscribeFirstPageTrial = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};

export const setFirstPageTrialOpen = (open: boolean): void => {
  if (open) sessionStorage.setItem(KEY, '1');
  else sessionStorage.removeItem(KEY);
  for (const listener of listeners) listener();
};

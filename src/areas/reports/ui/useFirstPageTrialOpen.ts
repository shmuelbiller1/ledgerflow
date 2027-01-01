import { useSyncExternalStore } from 'react';
import { firstPageTrialOpen, subscribeFirstPageTrial } from './firstPageTrial';

/** Whether the trial first page is open in this tab; the shell and Reports follow it. */
export const useFirstPageTrialOpen = () => useSyncExternalStore(subscribeFirstPageTrial, firstPageTrialOpen, () => false);

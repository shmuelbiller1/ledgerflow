/**
 * The product tour (P-08): a short first-run tour of the basics only (the overview, money in, money
 * out, the bank, reports, and the search box). Screens of modules a new workspace doesn't use yet
 * (stock, projects, payroll) are not in it (BB-07). It can be skipped, is remembered per person in
 * this browser, and can be taken again from Help.
 */
import type { PinnedPage } from './pinnedPages';
import { appHelpWords } from '../locales/areas/app-help';
import { appShared } from '../locales/areas/app-shared';

export interface TourStep { id: string; title: string; text: string; page?: PinnedPage }

export const TOUR_STEPS: TourStep[] = [
  { id: 'overview', get title() { return appHelpWords.t('productTour.overview'); }, get text() { return appShared.t('productTour.startHereEachDayNeeds'); }, page: { tab: 'dashboard' } },
  { id: 'sales', get title() { return appHelpWords.t('productTour.money'); }, get text() { return appHelpWords.t('productTour.salesHoldsYourInvoicesPayments'); }, page: { tab: 'sales' } },
  { id: 'purchases', get title() { return appHelpWords.t('productTour.moneyOut'); }, get text() { return appHelpWords.t('productTour.purchasesHoldsYourBillsWhat'); }, page: { tab: 'purchases' } },
  { id: 'bank', get title() { return appHelpWords.t('productTour.bank'); }, get text() { return appHelpWords.t('productTour.reconcileMatchesEachLineFrom'); }, page: { tab: 'reconciliation' } },
  { id: 'reports', get title() { return appHelpWords.t('productTour.reports'); }, get text() { return appHelpWords.t('productTour.profitLossBalanceSheetTrial'); }, page: { tab: 'reports' } },
  { id: 'search', get title() { return appHelpWords.t('productTour.findAnything'); }, get text() { return appHelpWords.t('productTour.pressCtrlKKMac'); } },
];

export const TOUR_EVENT = 'lf:start-tour';

const key = (uid: string) => `lf_tour_done_${uid}`;

/** Whether this person finished or skipped the tour in this browser (unknown storage: treated as done, so it never nags). */
export function tourDone(uid: string): boolean {
  try { return window.localStorage.getItem(key(uid)) === '1'; } catch { return true; }
}

export function markTourDone(uid: string): void {
  try { window.localStorage.setItem(key(uid), '1'); } catch { /* private mode: it shows again next time */ }
}

/** Open the tour from anywhere (Help → Take the tour). */
export const startTour = () => window.dispatchEvent(new window.Event(TOUR_EVENT));

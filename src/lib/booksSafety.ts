/**
 * EU-H2: "Your books are safe" — three plain facts on the overview, each with where to look: the last backup, how far
 * the books are closed, and the problems the data checks found. Read-only: worked out from what the app already knows.
 */
import type { BackupHealth } from './ledgerBackupHealth';
import type { CheckFinding } from './dataChecks';
import type { PinnedPage } from './pinnedPages';
import { booksWords } from '../locales/areas/books-words';

export interface SafetyRow { id: 'backup' | 'closed' | 'problems'; ok: boolean; text: string; page: PinnedPage }

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const monthName = (iso: string) => `${MONTHS[Number(iso.slice(5, 7)) - 1]} ${iso.slice(0, 4)}`;

export function booksSafety(input: { backup: BackupHealth; lockDate?: string | null; findings: readonly Pick<CheckFinding, 'severity'>[]; partial?: boolean; failed?: boolean }): SafetyRow[] {
  const { backup, lockDate, findings, partial, failed } = input;
  const backupRow: SafetyRow = backup.status === 'never'
    ? { id: 'backup', ok: false, text: booksWords.t('booksSafety.noBackupDownloadedYet'), page: { tab: 'settings', sub: 'export' } }
    : {
      id: 'backup', ok: backup.status === 'fresh',
      text: backup.daysSinceLastBackup === 0 ? booksWords.t('booksSafety.lastBackupToday') : backup.daysSinceLastBackup === 1 ? backup.isDue ? booksWords.t('booksSafety.lastBackup1DayAgo') : booksWords.t('booksSafety.lastBackup1DayAgo2') : backup.isDue ? booksWords.t('booksSafety.lastBackupDaysAgoTime', { daysSinceLastBackup: String(backup.daysSinceLastBackup) }) : booksWords.t('booksSafety.lastBackupDaysAgo', { daysSinceLastBackup: String(backup.daysSinceLastBackup) }),
      page: { tab: 'settings', sub: 'export' },
    };
  const closed = /^\d{4}-\d{2}-\d{2}$/.test(lockDate || '') ? lockDate! : null;
  const closedRow: SafetyRow = closed
    ? { id: 'closed', ok: true, text: booksWords.t('booksSafety.closedThrough', { monthName: monthName(closed) }), page: { tab: 'month-end-close' } }
    : { id: 'closed', ok: false, text: booksWords.t('booksSafety.noMonthClosedYet'), page: { tab: 'month-end-close' } };
  const serious = findings.filter(f => f.severity === 'high').length;
  const problemsRow: SafetyRow = failed
    ? { id: 'problems', ok: false, text: booksWords.t('booksSafety.yourBooksWereNotChecked'), page: { tab: 'data-health' } }
    : findings.length === 0
    // only part of the books was read: nothing found there is not the same as nothing wrong
    ? { id: 'problems', ok: !partial, text: partial ? booksWords.t('booksSafety.noProblemsFoundPartBooks') : booksWords.t('booksSafety.noProblemsFound'), page: { tab: 'data-health' } }
    : { id: 'problems', ok: serious === 0 && !partial, text: findings.length === 1 ? serious ? partial ? booksWords.t('booksSafety.1ProblemFoundSeriousPart', { serious }) : booksWords.t('booksSafety.1ProblemFoundSerious', { serious }) : partial ? booksWords.t('booksSafety.1ProblemFoundPartBooks') : booksWords.t('booksSafety.1ProblemFound') : serious ? partial ? booksWords.t('booksSafety.problemsFoundSeriousPartBooks', { count: findings.length, serious }) : booksWords.t('booksSafety.problemsFoundSerious', { count: findings.length, serious }) : partial ? booksWords.t('booksSafety.problemsFoundPartBooksChecked', { count: findings.length }) : booksWords.t('booksSafety.problemsFound', { count: findings.length }), page: { tab: 'data-health' } };
  return [backupRow, closedRow, problemsRow];
}

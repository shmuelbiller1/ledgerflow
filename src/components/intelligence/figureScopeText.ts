import { summarizeFigureScopes, type FigureScope } from '../../lib/figureScope';
import type { UiLanguage } from '../../lib/i18n/uiLanguage';
import { assistantDate, type AssistantText } from './assistantText';

const SHOWN_PERIODS = 3;

/** C04: what an answer's figures cover, in the reader's language: saved books or the draft, dates, basis, labels. */
export function figureScopeText(scopes: readonly FigureScope[], t: AssistantText, language: UiLanguage): { text: string; counted: 'posted' | 'draft' } | null {
  const s = summarizeFigureScopes(scopes);
  if (!s) return null;
  const date = (iso: string) => assistantDate(iso, language);
  const books = s.books === 'posted' ? t('Saved books only, no drafts')
    : s.books === 'mixed' ? t('Some figures count your draft, which is not in the books yet; others do not')
      : s.draftChanges === 1 ? t('Counts your draft: 1 change not in the books yet')
        : t('Counts your draft: {count} changes not in the books yet', { count: s.draftChanges });
  const periods = s.periods.slice(0, SHOWN_PERIODS).map(({ startDate, endDate }) =>
    startDate && endDate ? t('{start} to {end}', { start: date(startDate), end: date(endDate) })
      : endDate ? t('As of {date}', { date: date(endDate) })
        : startDate ? t('From {date}', { date: date(startDate) })
          : t('No dates chosen'));
  return {
    counted: s.books === 'posted' ? 'posted' : 'draft',
    text: [books, ...periods,
      ...(s.periods.length > SHOWN_PERIODS ? [t('and other dates')] : []),
      ...(s.cashBasis ? [s.cashBasis === 'all' ? t('Cash basis') : t('Some figures are on cash basis')] : []),
      ...(s.labelled ? [s.labelled === 'all' ? t('Only entries with the chosen labels') : t('Some figures count only entries with the chosen labels')] : []),
      ...(s.draftChangesLeftOut ? [t('Some drafted changes could not be applied and are not counted')] : []),
    ].join(' · '),
  };
}

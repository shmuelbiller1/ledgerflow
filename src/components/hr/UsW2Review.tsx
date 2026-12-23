/**
 * E-19: temporary W-2 boxes 1-6 review workspace.
 * Payroll gross is NOT presumed to be a W-2 taxable wage base.
 * Nothing is filed, persisted or posted.
 */
import { useMemo, useState } from 'react';
import type { PayRun } from '../../types';
import { useAuthStore } from '../../stores/useAuthStore';
import { useDataNeedsStore } from '../../stores/useDataNeedsStore';
import { LEDGER_COLLECTIONS } from '../../lib/ledgerCollections';
import { downloadCsv } from '../../lib/csvExport';
import { exactW2Cents, usW2Review, US_W2_REVIEW_YEARS, type W2ReviewEmployee } from '../../lib/tax/usW2Review';
import { hrWords } from '../../locales/areas/hr';
import { useArea } from '../../locales/useArea';
import { fillNodes } from '../../locales/fillNodes';

const BOXES = [
  { key: 'box1Cents', get name() { return hrWords.t('usW2Review.box1TaxableWages'); } },
  { key: 'box2Cents', get name() { return hrWords.t('usW2Review.box2FederalIncomeTax'); } },
  { key: 'box3Cents', get name() { return hrWords.t('usW2Review.box3SocialSecurityWages'); } },
  { key: 'box4Cents', get name() { return hrWords.t('usW2Review.box4EmployeeSocialSecurity'); } },
  { key: 'box5Cents', get name() { return hrWords.t('usW2Review.box5MedicareWagesTips'); } },
  { key: 'box6Cents', get name() { return hrWords.t('usW2Review.box6EmployeeMedicareTax'); } },
] as const;
type BoxKey = typeof BOXES[number]['key'];
type Draft = Partial<Record<BoxKey, string>> & { reviewed?: boolean };

export function UsW2Review({ payRuns, homeCurrency }: { payRuns: readonly PayRun[]; homeCurrency: string }) {
  const t = useArea(hrWords);
  const currentWorkspaceId = useAuthStore(s => s.currentWorkspaceId);
  const isGuest = useAuthStore(s => s.isGuest && !s.user);
  const loaded = useDataNeedsStore(s => s.loaded.payRuns);
  const loadedWorkspaceId = useDataNeedsStore(s => s.loadedWorkspaceId);
  const failed = useDataNeedsStore(s => s.failed.payRuns);
  const [expanded, setExpanded] = useState(false);
  const [year, setYear] = useState(2026);
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [confirmedYear, setConfirmedYear] = useState<number | null>(null);

  const yearRuns = useMemo(() => payRuns.filter(run =>
    run.workspaceId === currentWorkspaceId && run.status === 'processed' && run.date.startsWith(String(year) + '-')
  ), [payRuns, currentWorkspaceId, year]);

  const employeeNames = useMemo(() => {
    const names = new Map<string, string>();
    for (const run of yearRuns) for (const person of run.employees || []) {
      if (!person.contractor && person.employeeId && !names.has(person.employeeId)) names.set(person.employeeId, person.name);
    }
    return [...names].sort((a, b) => a[1].localeCompare(b[1]) || a[0].localeCompare(b[0]));
  }, [yearRuns]);

  const inputs = useMemo<W2ReviewEmployee[]>(() => employeeNames.map(([employeeId, name]) => {
    const draft = drafts[employeeId] || {};
    return {
      employeeId, name, currency: homeCurrency, sourceReviewed: draft.reviewed === true,
      ...(Object.fromEntries(BOXES.map(box => [box.key, exactW2Cents(draft[box.key])])) as Pick<W2ReviewEmployee, BoxKey>),
    };
  }), [employeeNames, drafts, homeCurrency]);

  const result = useMemo(() => usW2Review(inputs, year), [inputs, year]);
  const blockers = [
    ...(isGuest ? ['Demo payroll does not prove a tax-year history.'] : []),
    ...(!currentWorkspaceId ? ['Select a workspace before reviewing payroll.'] : []),
    ...(!loaded || loadedWorkspaceId !== currentWorkspaceId ? ['Pay runs have not finished loading for this workspace.'] : []),
    ...(failed ? ['The pay-run collection could not be loaded; retry before exporting.'] : []),
    ...(payRuns.length >= LEDGER_COLLECTIONS.payRuns.cap ? ['The pay-run browser history reached its limit and may omit older records.'] : []),
    ...(payRuns.some(run => run.workspaceId !== currentWorkspaceId) ? ['The pay-run cache contains a different workspace.'] : []),
    ...(homeCurrency.toUpperCase() !== 'USD' ? ['This worksheet requires a USD workspace and verified US payroll details.'] : []),
    ...result.blockers,
  ];
  const canDownload = blockers.length === 0 && result.canDownloadForReview && confirmedYear === year;

  const update = (employeeId: string, key: keyof Draft, value: string | boolean) => {
    setDrafts(previous => ({ ...previous, [employeeId]: { ...previous[employeeId], [key]: value } }));
    setConfirmedYear(null);
  };

  return (
    <section aria-labelledby="us-w2-review-title" className="space-y-3 rounded-lg border border-[var(--line)] bg-[var(--panel)] p-4 text-sm">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 id="us-w2-review-title" className="font-semibold text-[var(--text)]">{t('usW2Review.usW2AnnualWorksheet')}</h2>
          <p className="mt-1 max-w-3xl text-xs text-[var(--muted)]">
            {t('usW2Review.enterIndependentlyCheckedCalendarYear')}
          </p>
        </div>
        <button type="button" aria-expanded={expanded} aria-controls="us-w2-review-body"
          onClick={() => setExpanded(value => !value)}
          className="min-h-11 rounded-lg border border-[var(--line)] px-3 text-xs font-semibold">
          {expanded ? t('usW2Review.closeW2Worksheet') : t('usW2Review.reviewW2Boxes')}
        </button>
      </div>
      {expanded && <div id="us-w2-review-body" className="space-y-3">
        <label className="block text-xs font-semibold text-[var(--text)]" htmlFor="w2-review-year">{t('usW2Review.taxYear')}</label>
        <select id="w2-review-year" aria-label={t('usW2Review.w2ReviewYear')} value={year}
          onChange={event => { setYear(Number(event.target.value)); setDrafts({}); setConfirmedYear(null); }}
          className="input-field min-h-11 rounded-lg border border-[var(--line)] px-3">
          {US_W2_REVIEW_YEARS.map(row => <option key={row.year} value={row.year}>{row.year}</option>)}
        </select>
        <p className="rounded-lg bg-[var(--warn-soft)] p-3 text-xs text-[var(--warn)]">
          {t('usW2Review.loadedBrowserListMightOmit')}
        </p>
        {employeeNames.length === 0 && <p className="text-xs text-[var(--muted)]">{t('usW2Review.noProcessedEmployeePayLines')}</p>}
        {employeeNames.map(([id, name]) => <fieldset key={id} className="space-y-3 rounded-lg border border-[var(--line)] p-3">
          <legend className="px-1 font-semibold text-[var(--text)]"><bdi>{name}</bdi></legend>
          <p className="text-xs text-[var(--muted)]">{t('usW2Review.enterSixExactUsdAmounts')}</p>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {BOXES.map(box => <label key={box.key} className="space-y-1 text-xs text-[var(--text)]">
              <span className="block">{t('usW2Review.usd', { name: box.name })}</span>
              <input aria-label={t('usW2Review.for', { name: box.name, name2: name })} type="text" inputMode="decimal"
                value={drafts[id]?.[box.key] ?? ''} placeholder="0.00"
                onChange={event => update(id, box.key, event.target.value)}
                className="input-field min-h-11 w-full rounded-lg border border-[var(--line)] px-3 font-mono text-sm" />
            </label>)}
          </div>
          <label className="flex min-h-11 items-center gap-2 text-xs">
            <input type="checkbox" checked={drafts[id]?.reviewed === true}
              onChange={event => update(id, 'reviewed', event.target.checked)} />
            <span>{t('usW2Review.theseSixBoxFiguresWere')}</span>
          </label>
        </fieldset>)}
        {blockers.length > 0 && <ul role="alert" className="list-disc ps-5 text-xs text-[var(--warn)]">
          {[...new Set(blockers)].map(problem => <li key={problem}>{problem}</li>)}
        </ul>}
        <label className="flex min-h-11 items-center gap-2 text-xs">
          <input type="checkbox" checked={confirmedYear === year} disabled={blockers.length > 0}
            onChange={event => setConfirmedYear(event.target.checked ? year : null)} />
          <span>{t('usW2Review.iUnderstandContainsReviewedPartial')}</span>
        </label>
        <button type="button" disabled={!canDownload}
          className="min-h-11 rounded-lg border border-[var(--line)] px-3 text-xs font-semibold disabled:opacity-40"
          onClick={() => { if (canDownload) downloadCsv('w2-review-' + year + '.csv', [...result.headers], result.rows); }}>
          {t('usW2Review.downloadW2ReviewCsv')}
        </button>
        <p className="text-xs text-[var(--muted)]">
          {fillNodes(t('usW2Review.officialSourceWorksheetOmitsBoxes'), { link: <a href="https://www.irs.gov/instructions/iw2w3" target="_blank" rel="noopener noreferrer"
            className="underline">{t('usW2Review.irsW2W3')}</a> })}
        </p>
      </div>}
    </section>
  );
}

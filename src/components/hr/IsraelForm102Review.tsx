/**
 * E-18: on-screen, temporary manual review of Israeli payroll withholding.
 * This does not modify posted pay runs or pretend US taxes are Israeli taxes.
 * Historical PayRun has no Israel-specific breakdown: each displayed field
 * must be entered from independently reviewed payroll documentation.
 */
import { monthTitle } from '../../lib/monthTitle';
import { useMemo, useState } from 'react';
import type { PayRun } from '../../types';
import { getLocalDateISO, formatCurrency, formatDate, formatDecimal } from '../../lib/utils';
import { exactIlsCents, israel102Review, type Israel102ReviewRun } from '../../areas/tax/domain/tax/israel102Review';
import { hrWords } from '../../locales/areas/hr';
import { useArea } from '../../locales/useArea';
import { fillNodes } from '../../locales/fillNodes';

const INPUTS = [
  { key: 'incomeTax', get label() { return hrWords.t('israelForm102Review.incomeTaxWithheldSeparateTax'); } },
  { key: 'nationalEmployee', get label() { return hrWords.t('israelForm102Review.nationalInsuranceEmployee'); } },
  { key: 'nationalEmployer', get label() { return hrWords.t('israelForm102Review.nationalInsuranceEmployer'); } },
  { key: 'healthEmployee', get label() { return hrWords.t('israelForm102Review.healthInsuranceEmployee'); } },
] as const;

type FieldKey = typeof INPUTS[number]['key'];
type RunDraft = Partial<Record<FieldKey, string>> & { reviewed?: boolean };

export function IsraelForm102Review({
  payRuns, homeCurrency,
}: {
  payRuns: readonly PayRun[];
  homeCurrency: string;
}) {
  const t = useArea(hrWords);
  const [month, setMonth] = useState(() => getLocalDateISO().slice(0, 7));
  const [drafts, setDrafts] = useState<Record<string, RunDraft>>({});
  const [expanded, setExpanded] = useState(false);
  const posted = useMemo(() => payRuns.filter(run =>
    run.status === 'processed' && run.date.slice(0, 7) === month
  ), [payRuns, month]);
  const rowInputs = useMemo<Israel102ReviewRun[]>(() => posted.map(run => {
    const draft = drafts[run.id] || {};
    return {
      id: run.id, period: month, status: run.status, currency: homeCurrency,
      employeeCount: run.employeeCount,
      sourceReviewed: draft.reviewed === true,
      incomeTaxWithheldCents: exactIlsCents(draft.incomeTax),
      nationalEmployeeCents: exactIlsCents(draft.nationalEmployee),
      nationalEmployerCents: exactIlsCents(draft.nationalEmployer),
      healthEmployeeCents: exactIlsCents(draft.healthEmployee),
    };
  }), [posted, drafts, homeCurrency, month]);
  const review = useMemo(() => israel102Review(rowInputs, month), [rowInputs, month]);
  const canPreview = homeCurrency.toUpperCase() === 'ILS' && review.canReview;

  const update = (runId: string, field: FieldKey | 'reviewed', value: string | boolean) => {
    setDrafts(previous => ({
      ...previous, [runId]: { ...previous[runId], [field]: value },
    }));
  };
  return (
    <section aria-labelledby="il102-review-title" className="space-y-3 rounded-lg border border-[var(--line)] bg-[var(--panel)] p-4 text-sm">
      <div className="flex flex-wrap gap-3 items-start justify-between">
        <div>
          <h2 id="il102-review-title" className="font-semibold text-[var(--text)]">{t('israelForm102Review.israelForm102MonthlyReview')}</h2>
          <p className="text-xs text-[var(--muted)] mt-1 max-w-3xl">
            {t('israelForm102Review.nationalInsuranceForm102Covers')}
          </p>
        </div>
        <button type="button" aria-expanded={expanded} aria-controls="il102-review-body"
          onClick={() => setExpanded(value => !value)}
          className="btn-tonal min-h-11 px-3 text-xs font-semibold">
          {expanded ? t('israelForm102Review.closeReview') : t('israelForm102Review.reviewMonthlyTotals')}
        </button>
      </div>
      {expanded && (
        <div id="il102-review-body" className="space-y-4">
          <p className="text-xs text-[var(--warn)] bg-[var(--warn-soft)] rounded-lg p-3">
            {t('israelForm102Review.temporaryNonPersistentWorksheetPosted')}
          </p>
          <label className="block text-xs font-semibold text-[var(--text)]" htmlFor="il102-month">
            {t('israelForm102Review.payrollMonth')}
          </label>
          <input id="il102-month" aria-label={t('israelForm102Review.israeliPayrollMonth')} type="month" value={month}
            onChange={event => setMonth(event.target.value)}
            className="input-field min-h-11 rounded-lg border border-[var(--line)] px-3 text-sm" />
          {homeCurrency.toUpperCase() !== 'ILS' && (
            <p role="alert" className="text-xs text-[var(--neg)]">
              {t('israelForm102Review.workspaceNotDenominatedIlsEntity')}
            </p>
          )}
          {posted.length === 0 && (
            <p className="text-xs text-[var(--muted)]">{t('israelForm102Review.noProcessedPayRunsWere', { month: monthTitle(month) })}</p>
          )}
          {posted.map(run => (
            <fieldset key={run.id} className="rounded-lg border border-[var(--line)] p-3 space-y-3">
              <legend className="px-1 font-semibold text-[var(--text)]">
                {run.employeeCount === 1 ? fillNodes(t('israelForm102Review.1EmployeeOccurrence'), { date: <bdi>{formatDate(run.date)}</bdi> }) : fillNodes(t('israelForm102Review.employeeOccurrences'), { date: <bdi>{formatDate(run.date)}</bdi>, employeeCount: run.employeeCount })}
              </legend>
              <p className="text-xs text-[var(--muted)]">{t('israelForm102Review.fourExactIlsAmountsTaken')}</p>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {INPUTS.map(field => (
                  <label key={field.key} className="text-xs text-[var(--text)] space-y-1">
                    <span className="block">{field.label} (₪)</span>
                    <input type="text" inputMode="decimal"
                      aria-label={t('israelForm102Review.payRun', { label: field.label, date: formatDate(run.date) })}
                      value={drafts[run.id]?.[field.key] || ''}
                      placeholder={formatDecimal(0, 'ILS')}
                      onChange={event => update(run.id, field.key, event.target.value)}
                      className="input-field block w-full min-h-11 rounded-lg border border-[var(--line)] px-3 text-sm font-mono" />
                  </label>
                ))}
              </div>
              <label className="flex gap-2 items-start text-xs text-[var(--text)]">
                <input type="checkbox" checked={drafts[run.id]?.reviewed === true}
                  onChange={event => update(run.id, 'reviewed', event.target.checked)}
                  className="mt-1 size-4" />
                <span>{t('israelForm102Review.iCheckedTheseFiguresIsraeli')}</span>
              </label>
            </fieldset>
          ))}
          {review.errors.length > 0 && (
            <ul role="alert" className="text-xs text-[var(--neg)] list-disc ps-5">
              {review.errors.map(error => <li key={error}>{error}</li>)}
            </ul>
          )}
          {canPreview && (
            <dl aria-label={t('israelForm102Review.israeliMonthlyPayrollReviewTotals')} className="grid grid-cols-1 sm:grid-cols-2 gap-2 rounded-lg bg-[var(--surface)] p-3 text-xs">
              <div><dt>{t('israelForm102Review.reviewedPayRuns')}</dt><dd className="font-semibold">{review.runCount}</dd></div>
              <div><dt>{t('israelForm102Review.employeeOccurrencesNotUniquePeople')}</dt><dd className="font-semibold">{review.employeeOccurrences}</dd></div>
              <div><dt>{t('israelForm102Review.employeeNationalInsurance')}</dt><dd className="font-semibold">{formatCurrency(review.nationalEmployeeCents, 'ILS')}</dd></div>
              <div><dt>{t('israelForm102Review.employerNationalInsurance')}</dt><dd className="font-semibold">{formatCurrency(review.nationalEmployerCents, 'ILS')}</dd></div>
              <div><dt>{t('israelForm102Review.employeeHealthInsurance')}</dt><dd className="font-semibold">{formatCurrency(review.healthEmployeeCents, 'ILS')}</dd></div>
              <div><dt>{t('israelForm102Review.nationalHealthTotalReviewOnly')}</dt><dd className="font-semibold">{formatCurrency(review.nationalAndHealthCents, 'ILS')}</dd></div>
              <div><dt>{t('israelForm102Review.incomeTaxWithheldSeparateReporting')}</dt><dd className="font-semibold">{formatCurrency(review.incomeTaxWithheldCents, 'ILS')}</dd></div>
            </dl>
          )}
          <p className="text-xs text-[var(--muted)]">
            {fillNodes(t('israelForm102Review.officialGuidanceViewDoesNot'), { link: <a className="underline" target="_blank" rel="noopener noreferrer"
              href="https://www.gov.il/en/service/socialsecuritypaymentforemployees">{t('israelForm102Review.nationalInsuranceForm102')}</a> })}
          </p>
        </div>
      )}
    </section>
  );
}

import React, { useId } from 'react';
import { businessPresetName, setupText, setupTextWith } from '../../lib/i18n/setupTranslations';
import { presetForBusiness } from '../../lib/businessPresets';
import { missingCommonAccounts } from '../../areas/setup/domain/chartGaps';
import type { UiLanguage } from '../../lib/i18n/uiLanguage';
import { setupPlanTry, setupReportByLabel, usableSetupPlan, type SetupLabel, type SetupPlan } from '../../lib/setupPlan';
import ExpandableSection from '../ui/ExpandableSection';
import { formatMoney } from '../../lib/moneyFormat';

const TYPES = ['asset', 'liability', 'equity', 'revenue', 'expense'] as const;

interface AddressLike {
  line1?: string | null; line2?: string | null; city?: string | null;
  region?: string | null; postalCode?: string | null; country?: string | null;
}
const addressLine = (address: AddressLike | null | undefined): string =>
  address ? [address.line1, address.line2, address.city, address.region, address.postalCode, address.country]
    .filter((part): part is string => typeof part === 'string' && part.trim().length > 0).map(part => part.trim()).join(', ') : '';

interface RepairPreviewRow {
  label: string; action: string; from: string; into?: string; parent?: string;
  entriesChange: number; closedEntries: number;
}
interface RepairPreview {
  repairs: RepairPreviewRow[];
  entriesChange: number;
  closedEntries: number;
}

/** The values of a label, each under its parent. */
function Values({ values, parent = null }: { values: SetupLabel['values']; parent?: string | null }) {
  const here = values.filter(v => (v.parent || null) === parent);
  if (!here.length) return null;
  return (
    <ul className={parent === null ? 'text-sm' : 'ps-4 text-sm'}>
      {here.map(v => <li key={v.code}><bdi>{v.name}</bdi><Values values={values} parent={v.code} /></li>)}
    </ul>
  );
}

interface Props {
  plan: SetupPlan;
  language: UiLanguage;
  currency: string;
  repairPreview?: RepairPreview | null;
  answers: Record<string, string>;
  onAnswer: (question: string, answer: string) => void;
}

/** Everything the plan would save, in plain words, and what Flo still wants to know. */
export default function SetupPlanView({ plan: proposed, language, currency, repairPreview, answers, onAnswer }: Props) {
  const id = useId();
  const t = (key: Parameters<typeof setupText>[0]) => setupText(key, language);
  const count = (key: Parameters<typeof setupText>[0], n: number) => setupTextWith(key, language, { count: n });
  const { plan, left } = usableSetupPlan(proposed);
  const tryLines = setupPlanTry(plan);
  const chartGaps = missingCommonAccounts(plan.accounts);
  const report = setupReportByLabel(plan);
  const moneyCurrency = plan.business.currency || currency;
  const accountName = (code: string) => plan.accounts.find(a => a.code === code)?.name ?? code;
  const valueName = (labelId: string, valueCode: string) => {
    const label = plan.labels.find(l => l.id === labelId);
    return label?.values.find(v => v.code === valueCode)?.name ?? valueCode;
  };
  const place = (row: { account: string; labels?: Record<string, string> | null }) => [accountName(row.account), ...Object.entries(row.labels ?? {}).map(([label, value]) => {
    const found = plan.labels.find(l => l.id === label);
    return `${found?.name ?? label}: ${found?.values.find(v => v.code === value)?.name ?? value}`;
  })].join(' · ');
  const rows = (items: Array<{ key: string; from: string; to: string; note?: string | null }>) => (
    <dl className="space-y-2 text-sm">
      {items.map(r => <div key={r.key}><dt dir="auto">{r.from}</dt><dd dir="auto" className="ps-4 text-[var(--muted)]">{r.to}{r.note ? ` (${r.note})` : ''}</dd></div>)}
    </dl>
  );
  const b = plan.business;
  const detailRows: Array<[string, string]> = [];
  const addDetail = (label: string, value: string | null | undefined) => { if (value && value.trim()) detailRows.push([label, value.trim()]); };
  addDetail(t('setup.field.name'), b.name);
  addDetail(t('setup.ai.legalName'), b.legalName);
  addDetail(t('setup.field.currency'), b.currency);
  addDetail(t('setup.ai.country'), b.country);
  addDetail(t('setup.ai.accountingBasis'), b.accountingBasis ? t(`setup.ai.basis.${b.accountingBasis}`) : null);
  addDetail(t('setup.field.timezone'), b.timezone);
  addDetail(t('setup.field.fiscal'), b.fiscalYearStartMonth ? String(b.fiscalYearStartMonth) : null);
  const businessTypes = b.businessTypes?.length ? b.businessTypes : b.businessType ? [b.businessType] : [];
  // Name known kinds in words; a plan that still carries an unknown kind id shows its ids as saved.
  const knownBusinessTypes = businessTypes.every(id => Boolean(presetForBusiness(id)));
  const businessTypeNames = knownBusinessTypes
    ? businessTypes.map(id => businessPresetName(id, presetForBusiness(id)?.name ?? id, language)).join(', ')
    : businessTypes.join(', ');
  addDetail(t('setup.ai.businessTypes'), businessTypeNames || null);
  const termDays = b.paymentTermDays?.length ? b.paymentTermDays : b.invoiceSettings?.paymentTermDays;
  addDetail(t('setup.ai.paymentTerms'), termDays?.length ? termDays.join(', ') : null);
  addDetail(t('setup.ai.modules'), plan.modules?.length ? plan.modules.join(', ') : null);
  addDetail(t('setup.ai.address'), addressLine(b.address));
  const taxes = plan.taxSettings ?? [];
  const opening = plan.openingBalances;
  const planRepairs = plan.labelRepairs ?? [];
  const shared = (plan.sharedCosts ?? []).filter(cost => (cost.how === 'equal' || cost.how === 'fixed') && cost.shares?.length);
  const valueDetails = plan.labels.flatMap(label => label.values.flatMap(value => {
    const lines: string[] = [];
    if (value.legalName) lines.push(setupTextWith('setup.ai.valueLegalName', language, { value: value.legalName }));
    const address = addressLine(value.address);
    if (address) lines.push(setupTextWith('setup.ai.valueAddress', language, { value: address }));
    for (const tax of value.taxIds ?? []) lines.push(setupTextWith('setup.ai.valueTaxId', language, { value: `${tax.country} ${tax.kind} ${tax.value}` }));
    if (value.currency) lines.push(setupTextWith('setup.ai.valueCurrency', language, { value: value.currency }));
    for (const [key, paper] of Object.entries(value.paper ?? {}) as Array<[string, string | null | undefined]>) {
      if (typeof paper === 'string' && paper.trim()) lines.push(setupTextWith('setup.ai.valuePaper', language, { key, value: paper }));
    }
    return lines.length ? [{ key: `${label.id}/${value.code}`, name: `${label.name}: ${value.name}`, lines }] : [];
  }));

  return (
    <div className="space-y-4">
      <h3 className="font-semibold">{t('setup.ai.planHeading')}</h3>
      {plan.business.summary && <p dir="auto" className="text-sm">{plan.business.summary}</p>}
      {left > 0 && <p role="alert" className="text-sm">{count('setup.ai.leftOut', left)}</p>}

      {(detailRows.length > 0 || taxes.length > 0 || opening?.lines.length || planRepairs.length || shared.length || valueDetails.length > 0) && (
        <section className="space-y-3 rounded-lg border border-[var(--line)] p-3" aria-labelledby={`${id}-details`}>
          <h4 id={`${id}-details`} className="micro-label">{t('setup.ai.details')}</h4>
          {detailRows.length > 0 && (
            <dl className="space-y-1 text-sm">
              {detailRows.map(([label, value]) => (
                <div key={label}><dt className="text-[var(--muted)]">{label}</dt><dd dir="auto" className="ps-4"><bdi>{value}</bdi></dd></div>
              ))}
            </dl>
          )}
          {taxes.length > 0 && (
            <div className="space-y-1">
              <h5 className="text-sm font-semibold">{t('setup.ai.taxSettings')}</h5>
              <ul className="space-y-1 text-sm">
                {taxes.map(tax => (
                  <li key={`${tax.country}-${tax.kind}-${tax.number ?? ''}-${tax.ratePercent ?? ''}-${tax.foundIn ?? ''}`} dir="auto">
                    <bdi>{tax.country} {tax.kind}</bdi>
                    {tax.ratePercent != null && <> · {setupTextWith('setup.ai.rate', language, { rate: tax.ratePercent })}</>}
                    {tax.number && <> · {setupTextWith('setup.ai.taxNumber', language, { number: tax.number })}</>}
                    {tax.foundIn && <> · <bdi>{tax.foundIn}</bdi></>}
                  </li>
                ))}
              </ul>
            </div>
          )}
          {opening?.lines.length ? (
            <div className="space-y-1">
              <h5 className="text-sm font-semibold">{count('setup.ai.opening', opening.lines.length)}</h5>
              <p className="text-xs text-[var(--muted)]">{opening.date}</p>
              <dl className="space-y-1 text-sm">
                {opening.lines.map(line => (
                  <div key={line.account} className="flex flex-wrap justify-between gap-2">
                    <dt dir="auto"><bdi>{accountName(line.account)}</bdi></dt>
                    <dd dir="auto">{formatMoney(line.amountCents, moneyCurrency)}</dd>
                  </div>
                ))}
              </dl>
            </div>
          ) : null}
          {planRepairs.length > 0 && (
            <div className="space-y-1">
              <h5 className="text-sm font-semibold">{count('setup.ai.repairs', planRepairs.length)}</h5>
              <ul className="space-y-2 text-sm">
                {planRepairs.map(repair => {
                  const preview = repairPreview?.repairs.find(row => row.label === repair.label && row.action === repair.action && row.from === repair.from);
                  return (
                    <li key={`${repair.label}-${repair.action}-${repair.from}-${repair.into ?? repair.parent ?? ''}`} dir="auto">
                      <p>
                        {t(`setup.ai.repair.${repair.action}`)} · <bdi>{repair.label}</bdi>: <bdi>{valueName(repair.label, repair.from)}</bdi>
                        {repair.into && <> {setupTextWith('setup.ai.repairInto', language, { value: valueName(repair.label, repair.into) })}</>}
                        {repair.parent && <> {setupTextWith('setup.ai.repairUnder', language, { value: valueName(repair.label, repair.parent) })}</>}
                      </p>
                      {preview && (
                        <p className="text-xs text-[var(--muted)]">
                          {count('setup.ai.repairsChange', preview.entriesChange)}
                          {preview.closedEntries > 0 && <> · {count('setup.ai.repairsClosed', preview.closedEntries)}</>}
                        </p>
                      )}
                    </li>
                  );
                })}
              </ul>
            </div>
          )}
          {shared.length > 0 && (
            <div className="space-y-1">
              <h5 className="text-sm font-semibold">{count('setup.ai.sharedCosts', shared.length)}</h5>
              <ul className="space-y-2 text-sm">
                {shared.map(cost => (
                  <li key={cost.match} dir="auto">
                    <p><bdi>{cost.match}</bdi> · {cost.how === 'equal' ? t('setup.ai.how.equal') : cost.how === 'fixed' ? t('setup.ai.how.fixed') : ''}</p>
                    <ul className="ps-4 text-xs text-[var(--muted)]">
                      {(cost.shares ?? []).map(share => (
                        <li key={`${share.account ?? ''}-${share.percent}-${JSON.stringify(share.labels ?? {})}`}>
                          {share.percent}% {share.account ? accountName(share.account) : ''}{share.labels && Object.keys(share.labels).length ? ` · ${place({ account: share.account ?? '', labels: share.labels }).replace(/^[^·]*·\s*/, '')}` : ''}
                        </li>
                      ))}
                    </ul>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {valueDetails.length > 0 && (
            <div className="space-y-1">
              <h5 className="text-sm font-semibold">{t('setup.ai.valueDetails')}</h5>
              <ul className="space-y-2 text-sm">
                {valueDetails.map(detail => (
                  <li key={detail.key} dir="auto">
                    <p className="font-semibold"><bdi>{detail.name}</bdi></p>
                    <ul className="ps-4 text-xs text-[var(--muted)]">
                      {detail.lines.map(line => <li key={line}><bdi>{line}</bdi></li>)}
                    </ul>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </section>
      )}

      <section className="space-y-2" aria-labelledby={`${id}-labels`}>
        <h4 id={`${id}-labels`} className="micro-label">{t('setup.ai.labels')}</h4>
        {plan.labels.length === 0 && <p className="text-sm text-[var(--muted)]">{t('setup.ai.noLabels')}</p>}
        {plan.labels.map(label => (
          <div key={label.id} className="rounded-lg border border-[var(--line)] p-3 space-y-1">
            <p className="text-sm"><bdi className="font-semibold">{label.name}</bdi> <span className="text-[var(--muted)]">· {t(`setup.ai.role.${label.role}`)}</span></p>
            {label.why && <p dir="auto" className="text-xs text-[var(--muted)]">{label.why}</p>}
            {label.values.length > 8
              ? <ExpandableSection title={count('setup.ai.values', label.values.length)}><Values values={label.values} /></ExpandableSection>
              : <Values values={label.values} />}
          </div>
        ))}
      </section>

      {chartGaps.length > 0 && (
        <p className="text-xs text-[var(--muted)]">
          {setupTextWith('setup.ai.chartGaps', language, { accounts: chartGaps.map(gap => t(`setup.chart.gap.${gap}`)).join(', ') })}
        </p>
      )}
      <ExpandableSection title={count('setup.ai.accounts', plan.accounts.length)}>
        {TYPES.map(type => {
          const own = plan.accounts.filter(a => a.type === type);
          return own.length > 0 && (
            <div key={type} className="mb-3">
              <h5 className="micro-label">{t(`setup.ai.type.${type}`)}</h5>
              <ul className="text-sm">{own.map(a => <li key={a.code}><bdi>{a.code}</bdi> <bdi>{a.name}</bdi></li>)}</ul>
            </div>
          );
        })}
      </ExpandableSection>
      {plan.whatGoesWhere.length > 0 && <ExpandableSection title={t('setup.ai.where')}>{rows(plan.whatGoesWhere.slice(0, 3).map(g => ({ key: `${g.when} ${g.account}`, from: g.when, to: place(g), note: g.note })))}</ExpandableSection>}

      <ExpandableSection title={count('setup.ai.try', tryLines.length)}>
        <dl className="space-y-2 text-sm">
          {tryLines.map((line) => (
            <div key={`${line.line}|${line.account?.code ?? ''}|${line.labels.map(l => `${l.label}/${l.value}`).join(',')}`}><dt dir="auto">{line.line}</dt><dd dir="auto" className="ps-4 text-[var(--muted)]">
              {line.account ? line.account.name : '—'}{line.labels.length ? ` · ${line.labels.map(l => `${l.labelName}: ${l.valueName}`).join(' · ')}` : ''}
            </dd></div>
          ))}
        </dl>
        {report.byLabel.length > 0 && (
          <ul className="mt-3 space-y-1 text-sm">
            {report.byLabel.map(row => (
              <li key={`${row.label}/${row.value}`} dir="auto">{row.labelName}: {row.valueName} — {formatMoney(row.netCents, moneyCurrency)}</li>
            ))}
          </ul>
        )}
      </ExpandableSection>

      {(plan.stillToSetUp?.length ?? 0) > 0 && (
        <section className="space-y-1">
          <h4 className="micro-label">{t('setup.ai.still')}</h4>
          <ul className="list-disc ps-5 text-sm">{plan.stillToSetUp!.map(item => <li key={item} dir="auto">{item}</li>)}</ul>
        </section>
      )}
      {plan.oldAccounts.length > 0 && <ExpandableSection title={count('setup.ai.old', plan.oldAccounts.length)}>{rows(plan.oldAccounts.map(o => ({ key: o.from, from: o.from, to: place(o) })))}</ExpandableSection>}
      {plan.rules.length > 0 && <ExpandableSection title={count('setup.ai.rules', plan.rules.length)}>{rows(plan.rules.map(r => ({ key: `${r.contains} ${r.account}`, from: r.contains, to: place(r) })))}</ExpandableSection>}
      {plan.owners.length > 0 && (
        <ExpandableSection title={t('setup.ai.owners')}>
          <ul className="text-sm">{plan.owners.map(o => <li key={`${o.company}-${o.owner}`} dir="auto">{o.company}: {o.owner} {o.percent}%</li>)}</ul>
          <p className="text-xs text-[var(--muted)]">{t('setup.ai.ownersNote')}</p>
        </ExpandableSection>
      )}

      {plan.questions.length > 0 && (
        <section className="space-y-3" aria-labelledby={`${id}-questions`}>
          <h4 id={`${id}-questions`} className="micro-label">{t('setup.ai.questions')}</h4>
          {plan.questions.slice(0, 5).map((q, i) => (
            <div key={q.ask} className="space-y-1">
              <label htmlFor={`${id}-q${i}`} dir="auto" className="block text-sm">{q.ask}</label>
              {q.assumed && <p dir="auto" className="text-xs text-[var(--muted)]">{setupTextWith('setup.ai.assumed', language, { answer: q.assumed })}</p>}
              <input id={`${id}-q${i}`} dir="auto" maxLength={1000} className="input-field w-full px-3 py-2 bg-[var(--ink)] border border-[var(--line)] rounded-lg text-sm"
                value={answers[q.ask] ?? ''} onChange={e => onAnswer(q.ask, e.target.value)} />
            </div>
          ))}
        </section>
      )}
    </div>
  );
}

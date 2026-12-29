import React, { useId } from 'react';
import { setupText, setupTextWith } from '../../lib/i18n/setupTranslations';
import type { UiLanguage } from '../../lib/i18n/uiLanguage';
import { setupPlanTry, setupReportByLabel, usableSetupPlan, type SetupLabel, type SetupPlan } from '../../lib/setupPlan';
import ExpandableSection from '../ui/ExpandableSection';
import { formatMoney } from '../../lib/moneyFormat';

const TYPES = ['asset', 'liability', 'equity', 'revenue', 'expense'] as const;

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
  answers: Record<string, string>;
  onAnswer: (question: string, answer: string) => void;
}

/** Everything the plan would save, in plain words, and what Flo still wants to know. */
export default function SetupPlanView({ plan: proposed, language, answers, onAnswer }: Props) {
  const id = useId();
  const t = (key: Parameters<typeof setupText>[0]) => setupText(key, language);
  const count = (key: Parameters<typeof setupText>[0], n: number) => setupTextWith(key, language, { count: n });
  const { plan, left } = usableSetupPlan(proposed);
  const tryLines = setupPlanTry(plan);
  const report = setupReportByLabel(plan);
  const accountName = (code: string) => plan.accounts.find(a => a.code === code)?.name ?? code;
  const place = (row: { account: string; labels?: Record<string, string> | null }) => [accountName(row.account), ...Object.entries(row.labels ?? {}).map(([label, value]) => {
    const found = plan.labels.find(l => l.id === label);
    return `${found?.name ?? label}: ${found?.values.find(v => v.code === value)?.name ?? value}`;
  })].join(' · ');
  const rows = (items: Array<{ key: string; from: string; to: string; note?: string | null }>) => (
    <dl className="space-y-2 text-sm">
      {items.map(r => <div key={r.key}><dt dir="auto">{r.from}</dt><dd dir="auto" className="ps-4 text-[var(--muted)]">{r.to}{r.note ? ` (${r.note})` : ''}</dd></div>)}
    </dl>
  );

  return (
    <div className="space-y-4">
      <h3 className="font-semibold">{t('setup.ai.planHeading')}</h3>
      {plan.business.summary && <p dir="auto" className="text-sm">{plan.business.summary}</p>}
      {left > 0 && <p role="alert" className="text-sm">{count('setup.ai.leftOut', left)}</p>}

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
              <li key={`${row.label}/${row.value}`} dir="auto">{row.labelName}: {row.valueName} — {formatMoney(row.netCents, plan.business.currency)}</li>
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

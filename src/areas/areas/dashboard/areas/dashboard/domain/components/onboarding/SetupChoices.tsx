import React, { useState } from 'react';
import { BUSINESS_PRESETS } from '../../lib/businessPresets';
import { BUSINESS_TEMPLATES } from '../../lib/businessTemplates';
import { mergedTemplateAccounts } from '../../lib/templateMerge';
import { businessPresetName, setupText, setupTextWith } from '../../lib/i18n/setupTranslations';
import { templateDescriptionHe, templateNameHe } from '../../lib/i18n/onboardingTemplateCopy';
import type { UiLanguage } from '../../lib/i18n/uiLanguage';
import { localized } from '../../locales/config';
import type { DimensionDefinition } from '../../types';
import ExpandableSection from '../ui/ExpandableSection';
import type { ChosenLabel } from './setupLabels';

const LINE = 'flex items-center min-h-11 rounded-lg border border-[var(--line)] cursor-pointer has-[:checked]:border-[var(--brass)] has-[:checked]:bg-[var(--ink)]';
const CARD = `${LINE} gap-3 p-3`;
const CHIP = `${LINE} gap-2 px-3 py-2 text-sm`;
/** On a phone the whole row around it is the 44px target, so the box itself stays the size of the words. */
const BOX = 'max-md:h-5! max-md:w-5! max-md:min-h-0! max-md:min-w-0! shrink-0';
const FIELD = 'w-full px-3 py-2 bg-[var(--ink)] border border-[var(--line)] rounded-lg text-sm';

/** What the business does: as many as fit, never one of a list. */
export function BusinessKindsField({ kinds, onToggle, language }: { kinds: readonly string[]; onToggle: (id: string) => void; language: UiLanguage }) {
  const card = (preset: (typeof BUSINESS_PRESETS)[number]) => (
    <label key={preset.id} className={CARD}>
      <input type="checkbox" className={BOX} name="business-type" checked={kinds.includes(preset.id)} onChange={() => onToggle(preset.id)} />
      {businessPresetName(preset.id, preset.name, language)}
    </label>
  );
  return (
    <fieldset className="space-y-3">
      <legend className="text-sm text-[var(--muted)] mb-3">{setupText('setup.business.legend', language)}</legend>
      <div className="grid gap-2 grid-cols-2 lg:grid-cols-3">{BUSINESS_PRESETS.filter(p => !p.more).map(card)}</div>
      <ExpandableSection title={setupText('setup.business.more', language)} defaultOpen={BUSINESS_PRESETS.some(p => p.more && kinds.includes(p.id))}>
        <div className="grid gap-2 grid-cols-2 lg:grid-cols-3">{BUSINESS_PRESETS.filter(p => p.more).map(card)}</div>
      </ExpandableSection>
    </fieldset>
  );
}

interface LabelsProps {
  /** what is ticked now */
  chosen: readonly ChosenLabel[];
  /** labels these books already have: they stay as they are */
  existing: readonly DimensionDefinition[];
  /** every label on offer: the general ones and the person's own */
  offered: readonly DimensionDefinition[];
  onToggle: (id: string) => void;
  onNames: (id: string, names: string) => void;
  onOwnBalance: (id: string, own: boolean) => void;
  onAdd: (name: string) => void;
  language: UiLanguage;
}

/** What the person wants separate numbers for. The kinds of business only pre-tick it; any label goes with any business. */
export function LabelChoicesField({ chosen, existing, offered, onToggle, onNames, onOwnBalance, onAdd, language }: LabelsProps) {
  const [own, setOwn] = useState('');
  const add = () => { if (own.trim()) { onAdd(own.trim()); setOwn(''); } };
  return (
    <fieldset className="space-y-3 rounded-lg border border-[var(--line)] p-3">
      <legend className="px-1 font-semibold">{setupText('setup.labels.heading', language)}</legend>
      <p className="text-sm text-[var(--muted)]">{setupText('setup.labels.legend', language)}</p>
      {existing.length > 0 && <p className="text-sm">{setupTextWith('setup.labels.existing', language, { labels: existing.map(d => d.name).join(', ') })}</p>}
      <div className="flex flex-wrap gap-2">
        {offered.map(label => (
          <label key={label.id} className={CHIP}>
            <input type="checkbox" className={BOX} checked={chosen.some(c => c.label.id === label.id)} onChange={() => onToggle(label.id)} />
            <span dir="auto">{label.name}</span>
          </label>
        ))}
      </div>
      <div className="flex flex-wrap items-end gap-2">
        <div className="flex-1 min-w-[12rem] space-y-1">
          <label htmlFor="setup-own-label" className="micro-label">{setupText('setup.labels.own', language)}</label>
          <input id="setup-own-label" className={`input-field ${FIELD}`} dir="auto" maxLength={60} value={own} placeholder={setupText('setup.labels.own.example', language)}
            onChange={e => setOwn(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); add(); } }} />
        </div>
        <button type="button" className="btn-tonal min-h-11" onClick={add} disabled={!own.trim()}>{setupText('setup.labels.add', language)}</button>
      </div>
      {chosen.length > 0 && (
        <ul className="space-y-3 border-t border-[var(--line)] pt-3">
          {chosen.map(({ label, names }) => (
            <li key={label.id} className="grid gap-2 sm:grid-cols-[1fr_auto] sm:items-end">
              <div className="space-y-1">
                <label htmlFor={`setup-names-${label.id}`} className="micro-label">{setupTextWith('setup.labels.names', language, { label: label.name })}</label>
                <input id={`setup-names-${label.id}`} className={`input-field ${FIELD}`} dir="auto" value={names} placeholder={setupText('setup.labels.names.hint', language)}
                  onChange={e => onNames(label.id, e.target.value)} />
              </div>
              <label className="flex min-h-11 items-center gap-2 text-sm">
                <input type="checkbox" className={BOX} checked={label.role === 'self-balancing'} onChange={e => onOwnBalance(label.id, e.target.checked)}
                  aria-label={setupTextWith('setup.labels.balance.of', language, { label: label.name })} />
                {setupText('setup.labels.balance', language)}
              </label>
            </li>
          ))}
        </ul>
      )}
      <p className="text-xs text-[var(--muted)]">{setupText('setup.labels.later', language)}</p>
    </fieldset>
  );
}

/** The ready-made account lists: the ones that fit are ticked, several become one chart. */
export function ChartTemplatesField({ templates, hasAccounts, onChange, language }: {
  templates: readonly string[]; hasAccounts: boolean; onChange: (templates: string[]) => void; language: UiLanguage;
}) {
  // the lists that were ticked on arrival stay in view, also after unticking one
  const [first] = useState(() => new Set(templates));
  const accounts = templates.length > 1 ? mergedTemplateAccounts(templates) : BUSINESS_TEMPLATES[templates[0]]?.accounts || [];
  const card = (template: (typeof BUSINESS_TEMPLATES)[string]) => (
    <div key={template.id} className="flex items-start gap-3 p-3 rounded-lg border border-[var(--line)]">
      <input id={`tpl-${template.id}`} type="checkbox" className={`${BOX} max-md:mt-3`} name="template" checked={templates.includes(template.id)} aria-describedby={`tpl-${template.id}-desc`}
        onChange={() => onChange(templates.includes(template.id) ? templates.filter(id => id !== template.id) : [...templates, template.id])} />
      <div className="text-sm">
        <label htmlFor={`tpl-${template.id}`} className="flex min-h-11 md:min-h-0 items-center font-semibold cursor-pointer">{localized({ en: template.name, he: templateNameHe(template.id) ?? template.name }, language)}</label>
        <p id={`tpl-${template.id}-desc`} className="text-xs text-[var(--muted)]">{localized({ en: template.description, he: templateDescriptionHe(template.id) ?? template.description }, language)}</p>
      </div>
    </div>
  );
  const all = Object.values(BUSINESS_TEMPLATES);
  return (
    <fieldset className="space-y-2">
      <legend className="text-sm text-[var(--muted)] mb-2">{setupText('setup.chart.legend', language)}</legend>
      {hasAccounts && (
        <div className="flex items-start gap-2 p-3 rounded-lg border border-[var(--line)]">
          <input id="tpl-keep" type="checkbox" className={`${BOX} max-md:mt-3`} checked={templates.length === 0} onChange={() => onChange([])} />
          <label htmlFor="tpl-keep" className="flex min-h-11 md:min-h-0 items-center text-sm font-semibold cursor-pointer">{setupText('setup.chart.keep', language)}</label>
        </div>
      )}
      {all.filter(t => first.has(t.id)).map(card)}
      <ExpandableSection title={setupText('setup.chart.more', language)} defaultOpen={first.size === 0}>
        <div className="space-y-2">{all.filter(t => !first.has(t.id)).map(card)}</div>
      </ExpandableSection>
      {accounts.length > 0 && (
        <ExpandableSection title={setupTextWith('setup.chart.preview', language, { count: accounts.length })}>
          <ul className="grid gap-x-6 gap-y-1 text-sm sm:grid-cols-2" dir="ltr">
            {accounts.map(a => <li key={`${a.code}-${a.name}`}><span className="text-[var(--muted)]">{a.code}</span> {a.name}</li>)}
          </ul>
        </ExpandableSection>
      )}
    </fieldset>
  );
}

import { isRtl } from '../../../locales/config';
import { runCommand } from '../../../lib/runCommand';
import { guestSession, SAMPLE_WORKSPACE_ID } from '../../../lib/db/guestDatabase';
import { readGuestNumbering, saveGuestNumbering } from '../../../lib/guestNumbering';
import { useEffect, useId, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { Hash } from 'lucide-react';
import { useAuthStore } from '../../../stores/useAuthStore';
import { useLedgerStore } from '../../../stores/useLedgerStore';
import { useCurrentRole } from '../../../hooks/useCurrentRole';
import { previewNumber } from '../../../lib/documentNumbers';
import { settingsWords } from '../../../locales/areas/settings';
import { useArea } from '../../../locales/useArea';
import { fillNodes } from '../../../locales/fillNodes';
import { languageEndonym, localized, MENU_LANGUAGES, type Language } from '../../../locales/config';

type NumberedType = 'invoice' | 'bill' | 'estimate' | 'creditNote' | 'vendorCredit' | 'payment';
type SeriesLanguage = '' | Language;
interface SeriesView {
  type: NumberedType;
  entityId?: string;
  language?: Language;
  prefix: string;
  nextNumber: number;
  padding: number;
  next: string;
  highestUsed: number;
}

const LABELS: Record<NumberedType, string> = {
  get invoice() { return settingsWords.t('numberingSettings.invoices'); },
  get bill() { return settingsWords.t('numberingSettings.bills'); },
  get estimate() { return settingsWords.t('numberingSettings.estimates'); },
  get creditNote() { return settingsWords.t('numberingSettings.creditNotes'); },
  get vendorCredit() { return settingsWords.t('numberingSettings.vendorCredits'); },
  get payment() { return settingsWords.t('numberingSettings.payments'); },
};

function buildQueryPath(entityId: string, language: SeriesLanguage): string {
  const cleanEntity = entityId.trim();
  if (!cleanEntity && !language) return '/';
  const qs = new URLSearchParams();
  if (cleanEntity) qs.set('entityId', cleanEntity);
  if (language) qs.set('language', language);
  return `/?${qs.toString()}`;
}

async function api(
  workspaceId: string,
  path: string,
  init?: RequestInit,
  scope?: { entityId?: string; language?: Language },
): Promise<NumberingAnswer> {
  if (guestSession()) {
    if (!init || init.method !== 'PUT') return { series: readGuestNumbering(workspaceId, scope) };
    return { series: saveGuestNumbering(workspaceId, path.slice(1) as NumberedType, JSON.parse(String(init.body)), scope) };
  }
  if (workspaceId === SAMPLE_WORKSPACE_ID) throw new Error(settingsWords.t('alertsSettings.sampleCompanyClosed'));
  const data = await runCommand<NumberingAnswer>({
    path: `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/numbering${path}`,
    method: (init?.method as 'GET' | 'POST' | 'PUT' | 'DELETE') || 'GET',
    // the body is serialized text here, so it goes as it is: the route already read it that way
    rawBody: init?.body === undefined ? undefined : String(init.body),
  });
  return data;
}

/** What the numbering routes answer: the whole set, or the one series just saved. */
interface NumberingAnswer {
  series?: SeriesView[] | SeriesView;
  message?: string;
  [key: string]: unknown;
}

function SeriesRow({
  series,
  workspaceId,
  entityId,
  language,
  onSaved,
}: {
  series: SeriesView;
  workspaceId: string;
  entityId: string;
  language: SeriesLanguage;
  onSaved: (s: SeriesView) => void;
}) {
  const t = useArea(settingsWords);
  const id = useId();
  const [prefix, setPrefix] = useState(series.prefix);
  const [next, setNext] = useState(String(series.nextNumber));
  const [padding, setPadding] = useState(String(series.padding));
  const [saving, setSaving] = useState(false);
  const preview = previewNumber(prefix, Number(next), Number(padding));
  const changed = prefix !== series.prefix || Number(next) !== series.nextNumber || Number(padding) !== series.padding;

  const save = async () => {
    setSaving(true);
    try {
      const sampleSession = guestSession();
      const cleanEntity = entityId.trim();
      const scope = {
        ...(cleanEntity ? { entityId: cleanEntity } : {}),
        ...(language ? { language } : {}),
      };
      const payload = {
        prefix,
        nextNumber: Number(next),
        padding: Number(padding),
        ...scope,
      };
      const data = await api(workspaceId, `/${series.type}`, { method: 'PUT', body: JSON.stringify(payload) }, scope);
      if (guestSession() !== sampleSession || useAuthStore.getState().currentWorkspaceId !== workspaceId) return;
      const saved = data.series as SeriesView;
      onSaved(saved);
      toast.success(t('numberingSettings.nextNumber', { labels: LABELS[series.type], next: saved.next }));
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const field = 'w-full px-3 py-2 text-sm bg-[var(--ink)] border border-[var(--line)] rounded-lg text-[var(--text)]';
  return (
    <fieldset className="border border-[var(--line)] rounded-xl p-4 space-y-3">
      <legend className="px-1 text-sm font-bold text-[var(--text)]">{LABELS[series.type]}</legend>
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <div>
          <label htmlFor={`${id}-prefix`} className="block text-xs font-semibold text-[var(--muted)] mb-1">{t('numberingSettings.prefix')}</label>
          <input
            id={`${id}-prefix`}
            dir={language && isRtl(language) ? 'rtl' : undefined}
            value={prefix}
            maxLength={20}
            onChange={e => setPrefix(e.target.value)}
            className={['input-field', field].filter(Boolean).join(' ')}
          />
        </div>
        <div>
          <label htmlFor={`${id}-next`} className="block text-xs font-semibold text-[var(--muted)] mb-1">{t('numberingSettings.nextNumber2')}</label>
          <input id={`${id}-next`} type="number" min={1} value={next} onChange={e => setNext(e.target.value)} className={['input-field', field].filter(Boolean).join(' ')} />
        </div>
        <div>
          <label htmlFor={`${id}-pad`} className="block text-xs font-semibold text-[var(--muted)] mb-1">{t('numberingSettings.digits')}</label>
          <input id={`${id}-pad`} type="number" min={1} max={10} value={padding} onChange={e => setPadding(e.target.value)} className={['input-field', field].filter(Boolean).join(' ')} />
        </div>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3 text-xs">
        <p className="text-[var(--muted)]">
          {fillNodes(t('numberingSettings.next'), { preview: <span className="font-mono text-[var(--text)]" data-testid={`next-${series.type}`}>{preview}</span> })}
          {series.highestUsed > 0 && <> {t('numberingSettings.highestUsedPrefix', { highestUsed: series.highestUsed })}</>}
        </p>
        <button type="button" disabled={!changed || saving} aria-busy={saving} onClick={save} className="px-4 py-2 text-sm font-semibold rounded-lg bg-[var(--pos)] text-[var(--on-pos)] disabled:opacity-40">
          {saving ? t('alertsSettings.saving') : t('numberingSettings.save', { labels: LABELS[series.type].toLowerCase() })}
        </button>
      </div>
    </fieldset>
  );
}

/**
 * Settings → Document numbering (BA-07, A-131): prefix, next number and digits for invoices, bills,
 * estimates, credit notes, vendor credits and payments — at workspace default or per entity and
 * Hebrew/English document language. The server refuses a next number that is already used, so
 * numbers never repeat.
 */
export default function NumberingSettings() {
  const t = useArea(settingsWords);
  const workspaceId = useAuthStore(s => s.currentWorkspaceId);
  const dimensionNodes = useLedgerStore(s => s.dimensionNodes);
  const role = useCurrentRole();
  const canChange = role === 'owner' || role === 'accountant';
  const [entitySelect, setEntitySelect] = useState('');
  const [customEntity, setCustomEntity] = useState('');
  const [language, setLanguage] = useState<SeriesLanguage>('');
  const [series, setSeries] = useState<SeriesView[] | null>(null);
  const [error, setError] = useState('');
  const [version, setVersion] = useState(0);
  const load = () => { setError(''); setVersion(v => v + 1); };

  const entityNodes = useMemo(
    () => (dimensionNodes || []).filter(n => n.dimensionId === 'entity' && n.status !== 'archived'),
    [dimensionNodes],
  );
  const activeEntityId = entitySelect === '__custom__' ? customEntity.trim() : entitySelect;
  const awaitingCustomEntity = entitySelect === '__custom__' && !activeEntityId;

  useEffect(() => {
    let cancelled = false;
    if (!workspaceId || !canChange || awaitingCustomEntity) return undefined;
    const scope = {
      ...(activeEntityId ? { entityId: activeEntityId } : {}),
      ...(language ? { language } : {}),
    };
    api(workspaceId, buildQueryPath(activeEntityId, language), undefined, scope)
      .then(d => { if (!cancelled) setSeries((Array.isArray(d.series) ? d.series : []) as SeriesView[]); })
      .catch(err => { if (!cancelled) setError((err as Error).message); });
    return () => { cancelled = true; };
  }, [workspaceId, canChange, activeEntityId, awaitingCustomEntity, language, version]);

  const field = 'w-full px-3 py-2 text-sm bg-[var(--ink)] border border-[var(--line)] rounded-lg text-[var(--text)]';
  const visibleSeries = awaitingCustomEntity ? [] : series;

  return (
    <section className="space-y-4" aria-labelledby="numbering-title">
      <div className="flex items-center gap-2">
        <Hash aria-hidden="true" className="w-5 h-5 text-[var(--muted)]" />
        <h2 id="numbering-title" className="text-lg font-bold text-[var(--text)]">{t('numberingSettings.documentNumbering')}</h2>
      </div>
      <p className="text-sm text-[var(--muted)]">
        {t('numberingSettings.eachNewInvoiceBillEstimate')}
      </p>
      {canChange && (
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 p-3 rounded-xl border border-[var(--line)] bg-[var(--ink)]/40">
          <div>
            <label htmlFor="numbering-entity-scope" className="block text-xs font-semibold text-[var(--muted)] mb-1">
              {t('numberingSettings.entitySeries')}
            </label>
            <select
              id="numbering-entity-scope"
              value={entitySelect}
              onChange={e => setEntitySelect(e.target.value)}
              className={['input-field', field].filter(Boolean).join(' ')}
            >
              <option value="">{t('numberingSettings.workspaceDefault')}</option>
              {entityNodes.map(node => (
                <option key={node.id} value={node.id}>
                  {node.description} ({node.id})
                </option>
              ))}
              <option value="__custom__">{t('numberingSettings.customEntityCode')}</option>
            </select>
          </div>
          {entitySelect === '__custom__' && (
            <div>
              <label htmlFor="numbering-custom-entity" className="block text-xs font-semibold text-[var(--muted)] mb-1">
                {t('numberingSettings.entityCode')}
              </label>
              <input
                id="numbering-custom-entity"
                value={customEntity}
                maxLength={64}
                placeholder={t('numberingSettings.eGIlNorth')}
                onChange={e => setCustomEntity(e.target.value)}
                className={['input-field', field].filter(Boolean).join(' ')}
              />
            </div>
          )}
          <div>
            <label htmlFor="numbering-language-scope" className="block text-xs font-semibold text-[var(--muted)] mb-1">
              {t('numberingSettings.documentLanguage')}
            </label>
            <select
              id="numbering-language-scope"
              value={language}
              onChange={e => setLanguage(e.target.value as SeriesLanguage)}
              className={['input-field', field].filter(Boolean).join(' ')}
            >
              <option value="">{t('numberingSettings.allLanguagesDefault')}</option>
              {MENU_LANGUAGES.map(code => <option key={code} value={code}>{localized({ en: t('numberingSettings.englishEn'), he: t('numberingSettings.hebrewHe'), es: languageEndonym('es') }, code)}</option>)}
            </select>
          </div>
        </div>
      )}
      {!canChange && <p className="text-sm text-[var(--muted)]">{t('numberingSettings.onlyOwnersAccountantsChangeDocument')}</p>}
      {error && (
        <p role="alert" className="text-sm text-[var(--neg)]">
          {error} <button type="button" onClick={load} className="underline">{t('numberingSettings.tryAgain')}</button>
        </p>
      )}
      {canChange && !awaitingCustomEntity && !visibleSeries && !error && <p className="text-sm text-[var(--muted)]">{t('incomingEventsSettings.loading')}</p>}
      {canChange && awaitingCustomEntity && (
        <p className="text-sm text-[var(--muted)]">{t('numberingSettings.enterEntityCodeAboveInspect')}</p>
      )}
      {visibleSeries && workspaceId && visibleSeries.map(s => (
        <SeriesRow
          key={`${activeEntityId}-${language}-${s.type}-${s.prefix}-${s.nextNumber}-${s.padding}`}
          series={s}
          workspaceId={workspaceId}
          entityId={activeEntityId}
          language={language}
          onSaved={saved => setSeries(list => (list || []).map(x => x.type === saved.type ? saved : x))}
        />
      ))}
    </section>
  );
}

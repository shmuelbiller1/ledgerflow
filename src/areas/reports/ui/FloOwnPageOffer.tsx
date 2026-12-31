import { useState } from 'react';
import { useValuesWithProjects } from './useLabelValues';
import { useOwnPages } from '../../../hooks/useOwnPages';
import { useLedgerCollections } from '../../../hooks/useLedgerCollections';
import { useAuthStore } from '../../../stores/useAuthStore';
import { useDataNeedsStore } from '../../../stores/useDataNeedsStore';
import { useLedgerStore } from '../../../stores/useLedgerStore';
import { useOwnPageWords } from '../../../components/reporting/ownPages/useOwnPageWords';
import {
  checkRecipe, LABEL_ALL_VALUE, labelChoiceProblem, labelChoiceValues, OWN_PAGE_PERIODS, OWN_PAGE_REPORTS,
  type MovingPeriod, type PageRecipe, type RecipeBrick, type RecipeChoice, type RecipeContext,
} from '../../../lib/ownPages';
import { formatDate } from '../../../lib/utils';
import { reportFilterLabels } from '../../../lib/dimensionUtils';
import { PersonalPageBricks } from './PersonalPageBricks';
import { useArea } from '../../../locales/useArea';
import { ownPagesWords } from '../../../locales/areas/own-pages';

function choiceValueWords(choice: RecipeChoice, value: string,
  nodes: ReadonlyArray<{ id: string; dimensionId: string; description: string }>,
  dimensions: ReadonlyArray<{ id: string }>,
  periodName: (period: MovingPeriod) => string, page: (key: 'compareNone' | 'comparePrevious' | 'compareLastYear' | 'allValues' | 'choiceValueGone', params?: Record<string, string>) => string): string {
  if (choice.sets === 'label' && choice.label) {
    if (value === LABEL_ALL_VALUE) return page('allValues', { name: choice.name });
    const node = labelChoiceValues(choice.label, dimensions, nodes).values.find(item => item.id === value);
    return node?.name || page('choiceValueGone');
  }
  if (choice.sets === 'period' && (OWN_PAGE_PERIODS as readonly string[]).includes(value)) return periodName(value as MovingPeriod);
  if (choice.sets === 'compare') return value === 'previous' ? page('comparePrevious') : value === 'lastYear' ? page('compareLastYear') : page('compareNone');
  return value;
}

/**
 * Flo's offer: the page as it will look, with its settings, and two buttons. Keep saves through the same checked
 * recipe store as My pages, in the books the offer was made in; Not now saves nothing. The browser checks the offer
 * again before this draws.
 */
export function FloOwnPageOffer({ recipe, workspaceId }: { recipe: PageRecipe; workspaceId: string }) {
  const page = useArea(ownPagesWords);
  const { t, periodName, reportName } = useOwnPageWords();
  const nodes = useValuesWithProjects(true);
  const accounts = useLedgerStore(s => s.accounts);
  const vendors = useLedgerStore(s => s.vendors);
  const loaded = useDataNeedsStore(s => s.loaded);
  const loadedWorkspaceId = useDataNeedsStore(s => s.loadedWorkspaceId);
  const isGuest = useAuthStore(s => s.isGuest && !s.user);
  const workspace = useAuthStore(s => s.getCurrentWorkspace());
  const workspaces = useAuthStore(s => s.workspaces);
  const currentWorkspaceId = useAuthStore(s => s.currentWorkspaceId);
  useLedgerCollections('vendors', 'accounts');
  const { saveRecipe } = useOwnPages(workspaceId);
  const [name, setName] = useState(recipe.name);
  const [choices, setChoices] = useState<RecipeChoice[]>(recipe.choices);
  const [bricks, setBricks] = useState<RecipeBrick[]>(recipe.bricks);
  const [dismissed, setDismissed] = useState(false);
  const [kept, setKept] = useState(false);
  const [error, setError] = useState('');

  if (dismissed) return null;
  if (kept) return <p role="status" className="mt-3 rounded-lg border border-[var(--pos)]/30 p-3 text-sm text-[var(--text)]">{page('offerKept')}</p>;

  const dimensions: ReadonlyArray<{ id: string }> = reportFilterLabels(Array.isArray(workspace?.dimensions) ? workspace.dimensions : undefined);
  const labelValues = nodes.length ? (() => {
    const values: Record<string, string[]> = {};
    for (const node of nodes) {
      const list = values[node.dimensionId] ?? (values[node.dimensionId] = []);
      if (!list.includes(node.id)) list.push(node.id);
    }
    return values;
  })() : undefined;
  const ready = (key: 'accounts' | 'vendors') => isGuest || (loadedWorkspaceId === workspaceId && loaded[key] === true);
  const context: RecipeContext = {
    ...(Array.isArray(workspace?.dimensions) ? { labelIds: dimensions.map(dimension => dimension.id) } : {}),
    ...(labelValues ? { labelValues } : {}),
    freeLabelIds: dimensions.some(dimension => dimension.id === 'project') && !labelValues?.project?.length ? ['project'] : [],
    accountIds: ready('accounts') ? accounts.map(account => account.id) : undefined,
    vendorIds: ready('vendors') ? vendors.map(vendor => vendor.id) : undefined,
  };
  const previewName = name.trim() && name.trim().length <= 60 ? name.trim() : recipe.name;
  const previewInput: PageRecipe = { ...recipe, name: previewName, choices, bricks };
  const candidate = checkRecipe(previewInput, context);
  const preview = candidate ?? previewInput;
  const reportBricks = bricks.filter(brick => brick.kind === 'report' && brick.report);
  const setChoice = (id: string, value: string) => setChoices(list => list.map(choice => (choice.id === id ? { ...choice, value } : choice)));
  const setBrick = (id: string, patch: Partial<RecipeBrick>) => setBricks(list => list.map(brick => (brick.id === id ? { ...brick, ...patch } : brick)));
  const otherBooks = currentWorkspaceId !== workspaceId;
  const otherBooksName = workspaces.find(item => item.id === workspaceId)?.name || workspaceId;
  const why = (problem: string): string => ({
    name: t('ownPages.needsName'),
    duplicate: t('ownPages.nameTaken'),
    empty: page('offerInvalid'),
    full: page('tooLarge'),
    invalid: page('offerInvalid'),
    'not-stored': page('offerNotStored'),
  })[problem] ?? page('offerInvalid');
  const keep = () => {
    if (otherBooks) { setError(page('offerOtherBooks', { name: otherBooksName })); return; }
    if (!name.trim()) { setError(t('ownPages.needsName')); return; }
    const checked = checkRecipe({ ...recipe, name: name.trim(), choices, bricks }, context);
    if (!checked) { setError(page('offerInvalid')); return; }
    const result = saveRecipe(checked);
    if (!result.ok) { setError(why(result.problem)); return; }
    setError('');
    setKept(true);
  };

  return (
    <div role="group" aria-label={page('offerTitle')} className="mt-3 space-y-3 rounded-lg border border-[var(--line)] bg-[var(--panel)] p-3 text-sm text-[var(--text)]">
      <p className="font-semibold">{page('offerTitle')}</p>
      {otherBooks && <p role="note" className="rounded-lg border border-[var(--line)] bg-[var(--surface)] p-2 text-xs">
        {page('offerOtherBooks', { name: otherBooksName })}
      </p>}
      <label className="block font-semibold">{page('offerName')}
        <input aria-label={page('offerName')} value={name} maxLength={60} onChange={event => setName(event.target.value)}
          className="input-field mt-1 min-h-11 w-full rounded-lg border border-[var(--line)] bg-[var(--surface)] px-2 font-normal" />
      </label>
      {choices.length > 0 && <div className="flex flex-wrap gap-3">
        {choices.map(choice => {
          const labelOptions = choice.sets === 'label' && choice.label
            ? labelChoiceValues(choice.label, dimensions, nodes).values
            : null;
          const problem = choice.sets === 'label' ? labelChoiceProblem(choice, dimensions, nodes) : null;
          const missing = choice.sets === 'label' && choice.label && choice.value !== LABEL_ALL_VALUE
            && !(labelOptions ?? []).some(option => option.id === choice.value);
          const values = labelOptions ? [LABEL_ALL_VALUE, ...labelOptions.map(option => option.id)] : choice.values;
          return (
            <label key={choice.id} className="font-semibold">{choice.name}{' '}
              <select aria-label={`${page('offerChoice')} ${choice.name}`} value={choice.value} onChange={event => setChoice(choice.id, event.target.value)}
                className="input-field min-h-11 rounded-lg border border-[var(--line)] bg-[var(--surface)] px-2 font-normal">
                {values.map(value => <option key={value} value={value}>{choiceValueWords(choice, value, nodes, dimensions, periodName, page)}</option>)}
                {missing && choice.value !== LABEL_ALL_VALUE && !values.includes(choice.value) && <option value={choice.value}>{page('choiceValueGone')}</option>}
              </select>
              {problem && <span className="ms-2 text-xs font-normal text-[var(--neg)]" role="alert">{page(problem === 'unknown-label' ? 'labelGone' : 'choiceValueGone')}</span>}
            </label>
          );
        })}
      </div>}
      {reportBricks.length > 0 && <div className="grid gap-2 sm:grid-cols-2">
        {reportBricks.map(brick => {
          const report = brick.report && Object.hasOwn(OWN_PAGE_REPORTS, brick.report) ? OWN_PAGE_REPORTS[brick.report] : undefined;
          const reportTitle = brick.report ? reportName(brick.report) : '';
          const isCustomPeriod = typeof brick.period === 'object' && brick.period !== null;
          const customPeriod = isCustomPeriod ? brick.period as { startDate: string; endDate: string } : null;
          const listened = (brick.listensTo ?? []).map(id => choices.find(choice => choice.id === id))
            .filter((choice): choice is RecipeChoice => Boolean(choice));
          const periodChoice = [...listened].reverse().find(choice => choice.sets === 'period');
          const compareChoice = [...listened].reverse().find(choice => choice.sets === 'compare');
          const periodValue = periodChoice ? periodChoice.value : typeof brick.period === 'string' ? brick.period : '__custom__';
          return (
            <fieldset key={brick.id} className="space-y-1 rounded-lg border border-[var(--line)] p-2">
              <legend className="px-1 text-xs font-semibold">{reportTitle}</legend>
              <label className="block text-xs">{page('offerPeriod')}
                <select aria-label={`${reportTitle} ${page('offerPeriod')}`} value={periodValue}
                  onChange={event => {
                    if (event.target.value === '__custom__') return;
                    if (periodChoice) setChoice(periodChoice.id, event.target.value);
                    else setBrick(brick.id, { period: event.target.value as MovingPeriod });
                  }}
                  className="input-field mt-1 min-h-11 w-full rounded-lg border border-[var(--line)] bg-[var(--surface)] px-2">
                  {!periodChoice && customPeriod && <option value="__custom__">{formatDate(customPeriod.startDate)} – {formatDate(customPeriod.endDate)}</option>}
                  {(periodChoice ? periodChoice.values : OWN_PAGE_PERIODS).map(period => <option key={period} value={period}>{periodName(period as MovingPeriod)}</option>)}
                </select>
              </label>
              {report?.compare && (
                <label className="block text-xs">{page('offerCompare')}
                  <select aria-label={`${reportTitle} ${page('offerCompare')}`} value={compareChoice ? compareChoice.value : brick.compare ?? 'none'}
                    onChange={event => {
                      if (compareChoice) setChoice(compareChoice.id, event.target.value);
                      else setBrick(brick.id, { compare: event.target.value as 'none' | 'previous' | 'lastYear' });
                    }}
                    className="input-field mt-1 min-h-11 w-full rounded-lg border border-[var(--line)] bg-[var(--surface)] px-2">
                    {(compareChoice ? compareChoice.values : ['none', 'previous', 'lastYear']).map(value => (
                      <option key={value} value={value}>{value === 'previous' ? page('comparePrevious') : value === 'lastYear' ? page('compareLastYear') : page('compareNone')}</option>
                    ))}
                  </select>
                </label>
              )}
            </fieldset>
          );
        })}
      </div>}
      <p className="text-xs font-semibold uppercase tracking-wide text-[var(--muted)]">{page('offerPreview')}</p>
      <PersonalPageBricks recipe={preview} workspaceId={workspaceId} choicesEnabled={false} />
      {error && <p role="alert" className="text-[var(--neg)]">{error}</p>}
      <div className="flex flex-wrap gap-2">
        <button type="button" onClick={keep} disabled={otherBooks} className="btn-primary">{page('offerKeep')}</button>
        <button type="button" onClick={() => setDismissed(true)} className="btn-tonal">{page('offerNotNow')}</button>
      </div>
    </div>
  );
}

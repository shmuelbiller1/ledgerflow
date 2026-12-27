import { useState } from 'react';
import { useOwnPages } from '../../../hooks/useOwnPages';
import { useLedgerStore } from '../../../stores/useLedgerStore';
import { useOwnPageWords } from '../../../components/reporting/ownPages/useOwnPageWords';
import {
  checkRecipe, OWN_PAGE_PERIODS, type MovingPeriod, type PageRecipe, type RecipeBrick, type RecipeChoice,
} from '../../../lib/ownPages';
import { PersonalPageBricks } from './PersonalPageBricks';
import { useArea } from '../../../locales/useArea';
import { ownPagesWords } from '../../../locales/areas/own-pages';

function choiceValueWords(choice: RecipeChoice, value: string,
  nodes: ReadonlyArray<{ id: string; dimensionId: string; description: string }>,
  periodName: (period: MovingPeriod) => string, page: (key: 'compareNone' | 'comparePrevious' | 'compareLastYear') => string): string {
  if (choice.sets === 'label' && choice.label) return nodes.find(n => n.dimensionId === choice.label && n.id === value)?.description || value;
  if (choice.sets === 'period' && (OWN_PAGE_PERIODS as readonly string[]).includes(value)) return periodName(value as MovingPeriod);
  if (choice.sets === 'compare') return value === 'previous' ? page('comparePrevious') : value === 'lastYear' ? page('compareLastYear') : page('compareNone');
  return value;
}

/**
 * Flo's offer: the page as it will look, with its settings, and two buttons. Keep saves through the same checked
 * recipe store as My pages; Not now saves nothing. The browser checks the offer again before this draws.
 */
export function FloOwnPageOffer({ recipe, workspaceId }: { recipe: PageRecipe; workspaceId: string }) {
  const page = useArea(ownPagesWords);
  const { periodName } = useOwnPageWords();
  const nodes = useLedgerStore(s => s.dimensionNodes);
  const { saveRecipe } = useOwnPages();
  const [name, setName] = useState(recipe.name);
  const [choices, setChoices] = useState<RecipeChoice[]>(recipe.choices);
  const [bricks, setBricks] = useState<RecipeBrick[]>(recipe.bricks);
  const [dismissed, setDismissed] = useState(false);
  const [kept, setKept] = useState(false);
  const [error, setError] = useState('');

  if (dismissed) return null;
  if (kept) return <p role="status" className="mt-3 rounded-lg border border-[var(--pos)]/30 p-3 text-sm text-[var(--text)]">{page('offerKept')}</p>;

  const candidate = checkRecipe({ ...recipe, name, choices, bricks });
  const preview = candidate ?? recipe;
  const reportBricks = bricks.filter(brick => brick.kind === 'report' && brick.report);
  const setChoice = (id: string, value: string) => setChoices(list => list.map(choice => (choice.id === id ? { ...choice, value } : choice)));
  const setBrick = (id: string, patch: Partial<RecipeBrick>) => setBricks(list => list.map(brick => (brick.id === id ? { ...brick, ...patch } : brick)));
  const keep = () => {
    const checked = checkRecipe({ ...recipe, name: name.trim(), choices, bricks });
    if (!checked) { setError(page('offerInvalid')); return; }
    const result = saveRecipe(checked);
    if (!result.ok) { setError(result.problem === 'not-stored' ? page('offerNotStored') : page('offerInvalid')); return; }
    setError('');
    setKept(true);
  };

  return (
    <div role="group" aria-label={page('offerTitle')} className="mt-3 space-y-3 rounded-lg border border-[var(--line)] bg-[var(--panel)] p-3 text-sm text-[var(--text)]">
      <p className="font-semibold">{page('offerTitle')}</p>
      <label className="block font-semibold">{page('offerName')}
        <input aria-label={page('offerName')} value={name} maxLength={60} onChange={event => setName(event.target.value)}
          className="input-field mt-1 min-h-11 w-full rounded-lg border border-[var(--line)] bg-[var(--surface)] px-2 font-normal" />
      </label>
      {choices.length > 0 && <div className="flex flex-wrap gap-3">
        {choices.map(choice => (
          <label key={choice.id} className="font-semibold">{choice.name}{' '}
            <select aria-label={`${page('offerChoice')} ${choice.name}`} value={choice.value} onChange={event => setChoice(choice.id, event.target.value)}
              className="input-field min-h-11 rounded-lg border border-[var(--line)] bg-[var(--surface)] px-2 font-normal">
              {choice.values.map(value => <option key={value} value={value}>{choiceValueWords(choice, value, nodes, periodName, page)}</option>)}
            </select>
          </label>
        ))}
      </div>}
      {reportBricks.length > 0 && <div className="grid gap-2 sm:grid-cols-2">
        {reportBricks.map(brick => (
          <fieldset key={brick.id} className="space-y-1 rounded-lg border border-[var(--line)] p-2">
            <legend className="px-1 text-xs font-semibold">{brick.report}</legend>
            <label className="block text-xs">{page('offerPeriod')}
              <select aria-label={`${brick.report} ${page('offerPeriod')}`} value={typeof brick.period === 'string' ? brick.period : 'this-year'}
                onChange={event => setBrick(brick.id, { period: event.target.value as MovingPeriod })}
                className="input-field mt-1 min-h-11 w-full rounded-lg border border-[var(--line)] bg-[var(--surface)] px-2">
                {OWN_PAGE_PERIODS.map(period => <option key={period} value={period}>{periodName(period)}</option>)}
              </select>
            </label>
            <label className="block text-xs">{page('offerCompare')}
              <select aria-label={`${brick.report} ${page('offerCompare')}`} value={brick.compare ?? 'none'}
                onChange={event => setBrick(brick.id, { compare: event.target.value as 'none' | 'previous' | 'lastYear' })}
                className="input-field mt-1 min-h-11 w-full rounded-lg border border-[var(--line)] bg-[var(--surface)] px-2">
                <option value="none">{page('compareNone')}</option>
                <option value="previous">{page('comparePrevious')}</option>
                <option value="lastYear">{page('compareLastYear')}</option>
              </select>
            </label>
          </fieldset>
        ))}
      </div>}
      <p className="text-xs font-semibold uppercase tracking-wide text-[var(--muted)]">{page('offerPreview')}</p>
      <PersonalPageBricks recipe={preview} workspaceId={workspaceId} choicesEnabled={false} />
      {error && <p role="alert" className="text-[var(--neg)]">{error}</p>}
      <div className="flex flex-wrap gap-2">
        <button type="button" onClick={keep} className="btn-primary min-h-11 px-4">{page('offerKeep')}</button>
        <button type="button" onClick={() => setDismissed(true)} className="min-h-11 rounded-lg border border-[var(--line)] px-4 font-semibold">{page('offerNotNow')}</button>
      </div>
    </div>
  );
}

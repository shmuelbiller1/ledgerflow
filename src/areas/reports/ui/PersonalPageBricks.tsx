import { useMemo, useState } from 'react';
import { useAuthStore } from '../../../stores/useAuthStore';
import { useLedgerStore } from '../../../stores/useLedgerStore';
import { useUIStore } from '../../../stores/useUIStore';
import { useOwnPageWords } from '../../../components/reporting/ownPages/useOwnPageWords';
import {
  brickPartWithChoices, choiceLabelConflict, LABEL_ALL_VALUE, labelChoiceProblem, labelChoiceValues, pickedChoiceValue,
  type MovingPeriod, type PageRecipe, type RecipeBrick, type RecipeChoice,
} from '../../../lib/ownPages';
import { OwnPagePartView } from '../../../components/reporting/ownPages/OwnPagePartView';
import { OwnPageEntriesPanel } from './OwnPageEntriesPanel';
import { useArea } from '../../../locales/useArea';
import { ownPagesWords } from '../../../locales/areas/own-pages';

export interface PersonalPageBricksProps {
  recipe: PageRecipe;
  workspaceId: string;
  /** choices picked on screen (not saved): choice id -> value */
  picks?: Readonly<Record<string, string>>;
  onPick?: (choiceId: string, value: string) => void;
  /** false for a preview where the person only reads the offered page */
  choicesEnabled?: boolean;
}

function choiceName(choice: RecipeChoice, value: string, nodes: ReadonlyArray<{ id: string; dimensionId: string; description: string }>,
  periodName: (period: MovingPeriod) => string, page: (key: 'compareNone' | 'comparePrevious' | 'compareLastYear') => string): string {
  if (choice.sets === 'label' && choice.label) {
    const node = nodes.find(n => n.dimensionId === choice.label && n.id === value);
    return node?.description || value;
  }
  if (choice.sets === 'period' && (['this-month', 'last-month', 'this-quarter', 'last-quarter', 'this-year', 'last-year', 'last-12-months'] as string[]).includes(value)) {
    return periodName(value as MovingPeriod);
  }
  if (choice.sets === 'compare') return value === 'previous' ? page('comparePrevious') : value === 'lastYear' ? page('compareLastYear') : page('compareNone');
  return value;
}

function allValuesWords(choice: RecipeChoice, page: (key: 'allValues' | 'allHouses' | 'allProjects', params?: Record<string, string>) => string): string {
  const name = choice.name.toLowerCase();
  if (name.includes('house')) return page('allHouses');
  if (name.includes('project')) return page('allProjects');
  return page('allValues', { name: choice.name });
}

/** One brick of a recipe with its choices applied; an unknown brick says why it cannot be shown. */
function Brick({ brick, recipe, picks, workspaceId }: {
  brick: RecipeBrick; recipe: PageRecipe; picks: Readonly<Record<string, string>>; workspaceId: string;
}) {
  const page = useArea(ownPagesWords);
  const openRecord = useUIStore(s => s.openRecord);
  const workspace = useAuthStore(s => s.getCurrentWorkspace());
  const nodes = useLedgerStore(s => s.dimensionNodes);
  const [entries, setEntries] = useState<{ part: NonNullable<ReturnType<typeof brickPartWithChoices>>; accountId: string } | null>(null);
  const dimensions = (Array.isArray(workspace?.dimensions) ? workspace.dimensions : []) as Array<{ id: string }>;
  const listened = (brick.listensTo ?? []).map(id => recipe.choices.find(choice => choice.id === id)).filter((choice): choice is RecipeChoice => Boolean(choice));
  const choiceProblem = listened.map(choice => ({ choice, problem: labelChoiceProblem(choice, dimensions, nodes, picks) }))
    .find((item): item is { choice: RecipeChoice; problem: 'unknown-label' | 'missing-value' } => item.problem !== null);
  if (choiceProblem) {
    const reason = page(choiceProblem.problem === 'unknown-label' ? 'labelGone' : 'choiceValueGone');
    return <div className="rounded-lg border border-[var(--line)] bg-[var(--panel)] p-3 text-sm text-[var(--muted)]" data-testid="own-page-part">
      <p className="font-semibold">{page('notPossible')}</p>
      <p>{reason}</p>
    </div>;
  }
  if (choiceLabelConflict(brick, recipe.choices, picks)) {
    return <div className="rounded-lg border border-[var(--line)] bg-[var(--panel)] p-3 text-sm text-[var(--muted)]" data-testid="own-page-part">
      <p className="font-semibold">{page('notPossible')}</p>
      <p>{page('choiceConflict')}</p>
    </div>;
  }
  const part = brickPartWithChoices(brick, recipe.choices, picks);
  if (!part) {
    return <div className="rounded-lg border border-[var(--line)] bg-[var(--panel)] p-3 text-sm text-[var(--muted)]" data-testid="own-page-part">{page('notPossible')}</div>;
  }
  return (
    <div className="space-y-2">
      <OwnPagePartView
        part={part}
        workspaceId={workspaceId}
        onDrilldown={target => {
          if (target.kind === 'account') {
            setEntries({ part, accountId: target.targetId });
            return;
          }
          if (target.kind === 'transaction') openRecord({ type: 'transaction', id: target.targetId });
          else if (target.kind === 'party') openRecord({ type: /(^|-)ar-|open-invoices|receivable/.test(part.report) ? 'customer' : 'vendor', id: target.targetId });
          else if (target.kind === 'document') openRecord({ type: 'document', id: target.targetId });
        }}
      />
      {entries && <OwnPageEntriesPanel part={entries.part} accountId={entries.accountId} workspaceId={workspaceId} fiscalStart={workspace?.fiscalYearStartMonth} onClose={() => setEntries(null)} />}
    </div>
  );
}

/**
 * A whole recipe as the person sees it: its named choices (House, When, Compare with) over the bricks that listen to
 * them. Used by My pages and by the offer preview so both show the same page and the same requests.
 */
export function PersonalPageBricks({ recipe, workspaceId, picks: controlledPicks, onPick, choicesEnabled = true }: PersonalPageBricksProps) {
  const page = useArea(ownPagesWords);
  const { periodName } = useOwnPageWords();
  const nodes = useLedgerStore(s => s.dimensionNodes);
  const workspace = useAuthStore(s => s.getCurrentWorkspace());
  const [ownPicks, setOwnPicks] = useState<Record<string, string>>({});
  const picks = controlledPicks ?? ownPicks;
  const visibleChoices = useMemo(() => recipe.choices.filter(choice => recipe.bricks.some(brick => brick.listensTo?.includes(choice.id))), [recipe]);
  const dimensions = (Array.isArray(workspace?.dimensions) ? workspace.dimensions : []) as Array<{ id: string }>;
  const choose = (choiceId: string, value: string) => {
    if (onPick) onPick(choiceId, value);
    else setOwnPicks(previous => ({ ...previous, [choiceId]: value }));
  };
  return (
    <div className="space-y-3">
      {choicesEnabled && visibleChoices.length > 0 && (
        <div className="flex flex-wrap gap-3" data-print-hide>
          {visibleChoices.map(choice => {
            const value = pickedChoiceValue(choice, picks);
            const problem = choice.sets === 'label' ? labelChoiceProblem(choice, dimensions, nodes, picks) : null;
            const options = choice.sets === 'label' && choice.label
              ? labelChoiceValues(choice.label, dimensions, nodes).values.map(item => ({ id: item.id, name: item.name }))
              : choice.values.map(option => ({ id: option, name: choiceName(choice, option, nodes, periodName, page) }));
            const missing = choice.sets === 'label' && choice.label && value !== LABEL_ALL_VALUE && !options.some(option => option.id === value);
            return (
              <label key={choice.id} className="text-sm font-semibold">
                {choice.name}{' '}
                <select
                  aria-label={choice.name}
                  className="input-field min-h-11 rounded-lg border border-[var(--line)] bg-[var(--surface)] px-2"
                  value={value}
                  onChange={event => choose(choice.id, event.target.value)}
                >
                  {choice.sets === 'label' && <option value={LABEL_ALL_VALUE}>{allValuesWords(choice, page)}</option>}
                  {missing && <option value={value}>{page('choiceValueGone')}</option>}
                  {options.map(option => <option key={option.id} value={option.id}>{option.name}</option>)}
                </select>
                {problem && <span className="ms-2 text-xs font-normal text-[var(--neg)]" role="alert">{page(problem === 'unknown-label' ? 'labelGone' : 'choiceValueGone')}</span>}
              </label>
            );
          })}
        </div>
      )}
      {recipe.bricks.map(brick => <Brick key={brick.id} brick={brick} recipe={recipe} picks={picks} workspaceId={workspaceId} />)}
      {visibleChoices.length > 0 && <p className="sr-only">{page('choicesHelp')}</p>}
    </div>
  );
}

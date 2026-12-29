/**
 * The sample page Flo offers a guest. It uses the accounts and labels the open sample book really has, so the guest
 * can keep it; an empty book has no page to offer.
 */
import { reportFilterLabels } from '../../../../lib/dimensionUtils';
import { fiveShopsPage } from './fiveShops';
import { brickProblem, checkRecipe, type PageRecipe, type RecipeBrick, type RecipeContext } from './recipe';

export type GuestOfferWord = 'fiveShopsPageName' | 'fiveShopsShop' | 'fiveShopsWhen' | 'fiveShopsCompare' | 'samplePageName';

const ENGLISH: Record<GuestOfferWord, string> = {
  fiveShopsPageName: 'My shops', fiveShopsShop: 'Shop', fiveShopsWhen: 'When', fiveShopsCompare: 'Compare with',
  samplePageName: 'My sample page',
};

export interface GuestOfferBooks {
  accounts: ReadonlyArray<{ id: string; type?: string | null; category?: string | null }>;
  vendors: ReadonlyArray<{ id: string }>;
  dimensions?: ReadonlyArray<{ id: string; name?: string }> | null;
  nodes?: ReadonlyArray<{ id: string; dimensionId: string; status?: string }> | null;
}

function contextOf(books: GuestOfferBooks): RecipeContext {
  const dimensions = reportFilterLabels((books.dimensions || []).filter((d): d is { id: string; name?: string } => Boolean(d && typeof d.id === 'string' && d.id)));
  const labelIds = dimensions.map(d => d.id);
  const values: Record<string, string[]> = {};
  for (const node of books.nodes || []) {
    if (!node || node.status === 'archived') continue;
    (values[node.dimensionId] ||= []).push(node.id);
  }
  const labelValues = Object.keys(values).length ? values : undefined;
  return {
    labelIds,
    ...(labelValues ? { labelValues } : {}),
    freeLabelIds: labelIds.includes('project') && !labelValues?.project?.length ? ['project'] : [],
    accountIds: books.accounts.map(a => a.id),
    vendorIds: books.vendors.map(v => v.id),
  };
}

const checked = (candidate: unknown, context: RecipeContext): PageRecipe | null => {
  const page = checkRecipe(candidate, context);
  return page && page.bricks.every(brick => brickProblem(brick, context) === null) ? page : null;
};

/** A page that fits the open sample book, or null when the book has no account a page can show. */
export function guestOfferRecipe(books: GuestOfferBooks, word: (id: GuestOfferWord) => string = id => ENGLISH[id]): PageRecipe | null {
  const context = contextOf(books);
  const page = fiveShopsPage({
    name: word('fiveShopsPageName'), shop: word('fiveShopsShop'), when: word('fiveShopsWhen'), compare: word('fiveShopsCompare'),
  });
  const fiveShops = checked({ ...page, id: 'page-guest-offer', layer: 'person' }, context);
  if (fiveShops) return fiveShops;

  const income = books.accounts.find(a => a.type === 'income' || a.type === 'revenue' || a.category === 'Income' || a.category === 'Revenue' || a.category === 'Sales');
  const expense = books.accounts.find(a => a.type === 'expense' || a.category === 'Expense' || a.category === 'Expenses');
  if (!income && !expense) return null;

  const bricks: RecipeBrick[] = [];
  if (income) bricks.push({ id: 'income', kind: 'report', report: 'profit-and-loss', period: 'this-year', compare: 'lastYear', account: income.id });
  if (expense) bricks.push({ id: 'costs', kind: 'report', report: 'profit-and-loss', period: 'this-year', compare: 'lastYear', account: expense.id });
  bricks.push({ id: 'profit', kind: 'report', report: 'profit-and-loss', period: 'this-year', compare: 'lastYear' });
  return checked({ id: 'page-guest-offer', name: word('samplePageName').trim() || ENGLISH.samplePageName, layer: 'person', choices: [], bricks }, context);
}

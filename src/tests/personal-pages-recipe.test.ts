import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  brickProblem, checkBrick, checkRecipe, MAX_OWN_PAGES, MAX_PAGE_PARTS, OWN_PAGE_REPORTS, pageIdFor, parseRecipeStore,
  parseOwnPages, RECIPE_LAYERS, RECIPE_VERSION, recipeFromLink, recipeFromOwnPage, recipeProblems, recipeToOwnPage,
  serializeRecipeStore, withRecipe, type PageRecipe, type RecipeBrick, type RecipeChoice,
} from '../lib/ownPages';

const brick = (over: Partial<RecipeBrick> = {}): RecipeBrick => ({
  id: 'r1', kind: 'report', report: 'profit-and-loss', period: 'this-month', compare: 'none', labels: '', ...over,
});
const recipe = (over: Partial<PageRecipe> = {}): PageRecipe => ({
  version: RECIPE_VERSION, id: 'page-morning', name: 'Morning', layer: 'person', bricks: [brick()], choices: [], ...over,
});

test('an old saved page reads into the current form with the same name, order and figures', () => {
  const old = { version: 1, pages: [{ name: 'Old books', parts: [
    { report: 'profit-and-loss', period: 'this-month', compare: 'lastYear', labels: 'project=P1' },
    { report: 'balance-sheet', period: { startDate: '2026-01-01', endDate: '2026-03-31' }, compare: 'none', labels: '' },
  ] }] };
  const store = parseRecipeStore(JSON.stringify(old));
  assert.equal(store.newer.length, 0);
  assert.equal(store.recipes.length, 1);
  const [page] = store.recipes;
  assert.equal(page.version, 2);
  assert.equal(page.id, pageIdFor('Old books'));
  assert.equal(page.layer, 'person');
  assert.deepEqual(page.bricks.map(b => [b.id, b.report, b.period, b.compare, b.labels]), [
    ['r1', 'profit-and-loss', 'this-month', 'lastYear', 'project=P1'],
    ['r2', 'balance-sheet', { startDate: '2026-01-01', endDate: '2026-03-31' }, 'none', ''],
  ]);
  // the old API sees the same page as before
  assert.deepEqual(parseOwnPages(JSON.stringify(old)), old.pages);
  assert.deepEqual(recipeToOwnPage(page), old.pages[0]);
});

test('a checked recipe is saved with fixed ids and renamed without losing its id', () => {
  const raw = serializeRecipeStore({ recipes: [recipe()], newer: [] });
  const renamed = recipe({ name: 'Evening' });
  const result = withRecipe(raw, renamed, 'page-morning');
  assert.ok('text' in result);
  const back = parseRecipeStore(result.text).recipes;
  assert.equal(back.length, 1);
  assert.equal(back[0].id, 'page-morning', 'a renamed page keeps its fixed id');
  assert.equal(back[0].name, 'Evening');
  // a different recipe may not take the same id or name
  assert.deepEqual(withRecipe(result.text, recipe({ id: 'page-morning', name: 'Other' })), { problem: 'duplicate' });
  assert.deepEqual(withRecipe(result.text, recipe({ id: 'page-other', name: 'evening' })), { problem: 'duplicate' });
});

test('checks hold when a recipe is saved and again when one is opened: unknown keys, bad reports, code or SQL are refused', () => {
  assert.ok(checkRecipe(recipe()));
  // unknown key at every level
  assert.equal(checkRecipe({ ...recipe(), extra: 'x' } as unknown), null);
  assert.equal(checkRecipe(recipe({ bricks: [{ ...brick(), html: '<b>x</b>' } as unknown as RecipeBrick] })), null);
  assert.equal(checkRecipe(recipe({ bricks: [brick({ report: '<img src=x onerror=alert(1)>' })] })), null);
  assert.equal(checkRecipe(recipe({ bricks: [brick({ report: "'; DROP TABLE pages; --" })] })), null);
  // names, labels and choice text are plain text shown by React, so `<` and `>` stay valid
  assert.ok(checkRecipe(recipe({ name: '<script>alert(1)</script>' })), 'a name with < > stays text');
  assert.ok(checkRecipe(recipe({ name: 'Jobs < 5t' })));
  assert.ok(checkRecipe(recipe({ bricks: [brick({ labels: 'project=<Small jobs>' })] })), 'label syntax with angle brackets stays valid');
  assert.ok(checkRecipe(recipe({ choices: [{ id: 'pick', name: 'A < B', values: ['x > y'], value: 'x > y' }] })));
  // unknown brick and wrong kinds
  assert.equal(checkRecipe(recipe({ bricks: [{ id: 'b1', kind: 'iframe' } as unknown as RecipeBrick] })), null);
  assert.equal(checkRecipe(recipe({ bricks: [{ id: 'b1', kind: 'number', report: 'profit-and-loss' } as unknown as RecipeBrick] })), null);
  // limits
  assert.equal(checkRecipe(recipe({ name: 'x'.repeat(61) })), null);
  assert.equal(checkRecipe(recipe({ bricks: [] })), null);
  assert.equal(checkRecipe(recipe({ bricks: Array.from({ length: MAX_PAGE_PARTS + 1 }, (_, i) => brick({ id: `r${i + 1}` })) })), null);
  // invalid is refused on save, not kept
  assert.deepEqual(withRecipe(null, recipe({ id: 'Bad Id' })), { problem: 'invalid' });
  // a damaged page in the stored text is left out on open
  const damaged = JSON.stringify({ version: 2, pages: [recipe(), { ...recipe({ id: 'page-two', name: 'Two' }), extra: 1 }] });
  assert.deepEqual(parseRecipeStore(damaged).recipes.map(r => r.name), ['Morning']);
});

test('the form holds named choices, the four layers and what depends on what, with no circle', () => {
  const choices: RecipeChoice[] = [{ id: 'period', name: 'Period', values: ['this-month', 'last-year'], value: 'this-month' }];
  const withDeps = recipe({
    choices,
    bricks: [
      brick({ id: 'r1', listensTo: ['period'] }),
      brick({ id: 'r2', report: 'balance-sheet', period: 'this-year', dependsOn: ['r1', 'period'] }),
    ],
  });
  assert.ok(checkRecipe(withDeps));
  for (const layer of RECIPE_LAYERS) assert.ok(checkRecipe(recipe({ layer })), layer);
  // unknown layer, unknown choice, unknown dependency and a circle are refused
  assert.equal(checkRecipe(recipe({ layer: 'public' as 'person' })), null);
  assert.equal(checkRecipe(recipe({ bricks: [brick({ listensTo: ['nope'] })] })), null);
  assert.equal(checkRecipe(recipe({ bricks: [brick({ dependsOn: ['nope'] })] })), null);
  assert.equal(checkRecipe(recipe({ bricks: [brick({ id: 'r1', dependsOn: ['r2'] }), brick({ id: 'r2', dependsOn: ['r1'] })] })), null);
  assert.equal(checkRecipe(recipe({ choices: [choices[0], { ...choices[0] }], bricks: [brick()] })), null);
  // other known bricks can be stored empty for later steps, and name a choice they listen to
  assert.ok(checkRecipe(recipe({ choices, bricks: [{ id: 'n1', kind: 'number', listensTo: ['period'] }] })));
});

test('a page from a newer version opens for reading only and is kept byte for byte, never emptied or overwritten', () => {
  const future = { version: 3, name: 'Future page', layer: 'person', bricks: [{ id: 'n1', kind: 'sheet', columns: ['a'] }], choices: [], note: 'from a later version' };
  const stored = JSON.stringify({ version: RECIPE_VERSION, pages: [future, recipe()] });
  const opened = parseRecipeStore(stored);
  assert.deepEqual(opened.recipes.map(r => r.name), ['Morning']);
  assert.equal(opened.newer.length, 1);
  assert.equal(opened.newer[0].name, 'Future page');
  assert.deepEqual(opened.newer[0].raw, future);
  // saving another page keeps the newer page exactly as it was
  const saved = withRecipe(stored, recipe({ id: 'page-two', name: 'Two', bricks: [brick({ id: 'r1', report: 'balance-sheet', period: 'this-year' })] }));
  assert.ok('text' in saved);
  const after = JSON.parse(saved.text) as { pages: unknown[] };
  assert.ok(after.pages.some(p => JSON.stringify(p) === JSON.stringify(future)), 'newer page is not rewritten');
  // the same name as a newer page may not be taken
  assert.deepEqual(withRecipe(stored, recipe({ id: 'page-three', name: 'future page' })), { problem: 'duplicate' });
  // a whole store written by a newer version is kept aside, not read as current pages
  const futureStore = parseRecipeStore(JSON.stringify({ version: 9, pages: [future] }));
  assert.equal(futureStore.recipes.length, 0);
  assert.deepEqual(futureStore.newer.map(n => n.name), ['Future page']);
});

test('a page keeps as many as fit, each name once, and all newer pages beside them', () => {
  let raw = JSON.stringify({ version: RECIPE_VERSION, pages: [{ version: 3, name: 'Later', raw: true }] });
  for (let i = 0; i < MAX_OWN_PAGES; i++) {
    const result = withRecipe(raw, recipe({ id: `page-${i}`, name: `Page ${i}`, bricks: [brick({ id: `r${i % 8 + 1}` })] }));
    assert.ok('text' in result);
    raw = result.text;
  }
  assert.deepEqual(withRecipe(raw, recipe({ id: 'page-one-more', name: 'One more' })), { problem: 'full' });
  assert.equal(parseRecipeStore(raw).newer.length, 1);
});

test('what a report cannot do is said with its reason, never dropped in silence', () => {
  const ids = Object.keys(OWN_PAGE_REPORTS);
  assert.equal(ids.length, 21, '21 reports can stand on a page');
  assert.equal(ids.filter(id => OWN_PAGE_REPORTS[id].labels).length, 13, '13 take labels');
  assert.equal(ids.filter(id => OWN_PAGE_REPORTS[id].compare).length, 7, '7 can be compared');
  assert.equal(brickProblem(brick()), null);
  // budget-vs-actual takes no labels: the brick stays whole with the reason
  const labelsOnBudget = brick({ id: 'b1', report: 'budget-vs-actual', labels: 'project=P1' });
  assert.deepEqual(brickProblem(labelsOnBudget), { reason: 'labels-not-supported', report: 'budget-vs-actual' });
  // ar-aging-summary cannot be compared
  assert.deepEqual(brickProblem(brick({ report: 'ar-aging-summary', compare: 'previous' })), { reason: 'compare-not-supported', report: 'ar-aging-summary' });
  // an unknown report is named as such, not fetched and not silently dropped
  assert.deepEqual(brickProblem(brick({ report: 'no-such-report' })), { reason: 'unknown-report', report: 'no-such-report' });
  const stored = recipe({ bricks: [labelsOnBudget, brick({ id: 'r2' })] });
  const checked = checkRecipe(stored);
  assert.ok(checked, 'the recipe is saved with the request the report cannot honour');
  assert.equal(checked.bricks.length, 2);
  assert.deepEqual(recipeProblems(checked).map(p => [p.brick.id, p.problem.reason]), [['b1', 'labels-not-supported']]);
  // a brick that is valid passes the same check
  assert.equal(checkBrick(brick({ labels: 'project=P1' }))?.labels, 'project=P1');
});

test('the outside link reads into the same recipe, at most 8 parts, and old pages link as before', () => {
  const parts = Array.from({ length: 8 }, (_, i) => `part=profit-and-loss~this-month~none~project%3Dp${i}`).join('&');
  const read = recipeFromLink(`?report=my-pages&books=w1&page=Linked&${parts}`);
  assert.ok(read && read !== 'invalid');
  assert.equal(read.books, 'w1');
  assert.equal(read.recipe.name, 'Linked');
  assert.equal(read.recipe.bricks.length, 8);
  assert.equal(read.recipe.bricks[0].labels, 'project=p0');
  assert.equal(recipeFromLink(`?report=my-pages&books=w1&page=Too+many&${parts}&part=profit-and-loss~this-month~none~project%3Dp9`), 'invalid');
  assert.equal(recipeFromLink('?report=my-pages&page=No+books&part=profit-and-loss~this-month~none'), 'invalid');
  // old recipe and new recipe give the same parts
  const old = recipeFromOwnPage({ name: 'Linked', parts: [{ report: 'profit-and-loss', period: 'this-month', compare: 'none', labels: 'p0' }] });
  assert.deepEqual(recipeToOwnPage(old), { name: 'Linked', parts: [{ report: 'profit-and-loss', period: 'this-month', compare: 'none', labels: 'p0' }] });
});

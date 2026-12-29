import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  accountFamily, ACCOUNT_FAMILY_ROW_REPORTS, CUSTOMER_PARTY_REPORTS, figureAccounts, partyRecordType, VENDOR_PARTY_REPORTS, brickPartWithChoices, brickProblem, checkBrick, checkChoice, checkRecipe, choiceLabelConflict, entriesRequest,
  entriesRequests, LABEL_ALL_VALUE, labelChoiceProblem, labelChoiceValues, MAX_OWN_PAGES, MAX_PAGE_PARTS, OWN_PAGE_REPORTS,
  pageIdFor, parseRecipeStore, parseOwnPages, RECIPE_LAYERS, RECIPE_VERSION, RECIPE_VERSION_WITH_CHOICE_SETS, RECIPE_VERSION_WITH_ROW_FIELDS, ownPageFromLink, ownPageLink,
  recipeFromLink, recipeFromOwnPage, recipeProblems, recipeToOwnPage, serializeRecipeStore, withRecipe,
  type PageRecipe, type RecipeBrick, type RecipeChoice,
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
  const future = { version: 4, name: 'Future page', layer: 'person', bricks: [{ id: 'n1', kind: 'sheet', columns: ['a'] }], choices: [], note: 'from a later version' };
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
  let raw = JSON.stringify({ version: RECIPE_VERSION, pages: [{ version: 4, name: 'Later', raw: true }] });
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


const shopChoice: RecipeChoice = { id: 'shop', name: 'Shop', values: [], value: 'alder', sets: 'label', label: 'location' };

test('version: a page with sets is version 3, a page without sets stays version 2, and the older reader keeps version 3 aside', () => {
  const plain = recipe();
  assert.equal(plain.version, 2);
  const checkedPlain = checkRecipe(plain);
  assert.equal(checkedPlain?.version, 2);
  // a version 2 page may not carry a sets choice, and a version 3 page may not lack one
  assert.equal(checkRecipe({ ...plain, version: 3 }), null);
  assert.equal(checkRecipe({ ...plain, version: 2, choices: [shopChoice], bricks: [brick({ listensTo: ['shop'] })] }), null);
  const checkedSet = checkRecipe({ ...plain, id: 'page-set', name: 'Set', version: 3, choices: [shopChoice], bricks: [brick({ listensTo: ['shop'] })] });
  assert.equal(checkedSet?.version, RECIPE_VERSION_WITH_CHOICE_SETS);
  assert.equal(checkRecipe({ ...checkedSet, version: undefined })?.version, 3, 'the version follows the choices, never the saved label');

  const text = serializeRecipeStore({ recipes: [checkedPlain!, checkedSet!], newer: [] });
  const outer = JSON.parse(text) as { version: number; pages: Array<Record<string, unknown>> };
  assert.equal(outer.version, RECIPE_VERSION, 'the outer store stays version 2 for the live reader');
  assert.equal(outer.pages[0].version, undefined, 'a page without sets stays version 2');
  assert.equal(outer.pages[1].version, 3, 'a page with sets says version 3 in the stored row');
  assert.equal(outer.pages[1].choices && (outer.pages[1].choices as Array<Record<string, unknown>>)[0].values, undefined, 'a label choice has no fixed values list');

  const read = parseRecipeStore(text);
  assert.deepEqual(read.recipes.map(r => [r.name, r.version]), [['Morning', 2], ['Set', 3]]);
  assert.equal(read.newer.length, 0, 'this program opens its own version 3 pages');

  // the reader from #2007 reads only item version 2 as its own and keeps item version 3 byte for byte as newer
  const oldReader = (raw: string) => {
    const parsed = JSON.parse(raw) as { pages: Array<Record<string, unknown>> };
    const mine: unknown[] = [];
    const newer: unknown[] = [];
    for (const item of parsed.pages) {
      const v = item.version;
      if (v === undefined || v === 2) { if (checkRecipe(item)) mine.push(item); }
      else if (typeof v === 'number' && v > 2) newer.push(item);
    }
    return { mine, newer };
  };
  const old = oldReader(text);
  assert.deepEqual(old.mine.map(item => (item as { name: string }).name), ['Morning']);
  assert.equal(old.newer.length, 1);
  assert.deepEqual(old.newer[0], outer.pages[1], 'the older program keeps the version 3 page exactly');
});

test('label choices: values come from the books each time, a renamed value stays chosen, and a deleted one never means all', () => {
  const dims = [{ id: 'location' }];
  const nodes = ['alder', 'birch', 'cedar'].map(id => ({ id, dimensionId: 'location', description: id[0].toUpperCase() + id.slice(1), status: 'active' }));
  nodes.push({ id: 'hidden', dimensionId: 'location', description: 'Hidden', status: 'archived' });
  assert.deepEqual(labelChoiceValues('location', dims, nodes).values.map(v => v.id), ['alder', 'birch', 'cedar']);
  const six = [...nodes, { id: 'fir', dimensionId: 'location', description: 'Fir Shop', status: 'active' }];
  assert.ok(labelChoiceValues('location', dims, six).values.some(v => v.id === 'fir'), 'a sixth shop appears without changing the page');
  // renamed value: the id stays chosen, the new name is shown
  const renamed = nodes.map(node => (node.id === 'alder' ? { ...node, description: 'Alder Manor' } : node));
  assert.equal(labelChoiceValues('location', dims, renamed).values.find(v => v.id === 'alder')?.name, 'Alder Manor');
  assert.equal(labelChoiceProblem(shopChoice, dims, renamed, { shop: 'alder' }), null);
  // deleted value or deleted label: said, never turned into all
  assert.equal(labelChoiceProblem(shopChoice, dims, nodes.filter(node => node.id !== 'alder')), 'missing-value');
  assert.equal(labelChoiceProblem(shopChoice, [], nodes), 'unknown-label');
  assert.equal(brickPartWithChoices(brick({ labels: 'project=P1', listensTo: ['shop'] }), [shopChoice], { shop: LABEL_ALL_VALUE })?.labels, 'project=P1', 'All adds no clause and keeps the brick');
  // a label choice has no fixed values list in the schema
  assert.equal(checkChoice({ id: 'shop', name: 'Shop', values: ['alder'], value: 'alder', sets: 'label', label: 'location' }), null);
  assert.ok(checkChoice({ id: 'shop', name: 'Shop', value: 'alder', sets: 'label', label: 'location' }));
});

test('a label choice narrows the brick own clause and never widens it; when nothing fits it says so', () => {
  const narrowed = brick({ labels: 'location=alder|birch', listensTo: ['shop'] });
  assert.equal(brickPartWithChoices(narrowed, [shopChoice], { shop: 'alder' })?.labels, 'location=alder');
  assert.equal(brickPartWithChoices(narrowed, [shopChoice], { shop: 'birch' })?.labels, 'location=birch');
  const cedar = brickPartWithChoices(narrowed, [shopChoice], { shop: 'cedar' });
  assert.equal(cedar, null, 'shop C is outside the brick clause A or B, so nothing is shown');
  assert.equal(choiceLabelConflict(narrowed, [shopChoice], { shop: 'cedar' }), true);
  assert.equal(choiceLabelConflict(narrowed, [shopChoice], { shop: 'alder' }), false);
  assert.equal(brickPartWithChoices(narrowed, [shopChoice], { shop: LABEL_ALL_VALUE })?.labels, 'location=alder|birch');
  // a clause on another label stays
  assert.equal(brickPartWithChoices(brick({ labels: 'project=P1', listensTo: ['shop'] }), [shopChoice], { shop: 'alder' })?.labels, 'project=P1;location=alder');
  // an exclusion is kept too
  const excluded = brick({ labels: 'location!=alder', listensTo: ['shop'] });
  assert.equal(brickPartWithChoices(excluded, [shopChoice], { shop: 'alder' }), null);
  assert.equal(brickPartWithChoices(excluded, [shopChoice], { shop: 'birch' })?.labels, 'location=birch');
});

test('a label choice beneath a left-out value is refused, using the tree of values', () => {
  const nodes = [
    { id: 'alder', dimensionId: 'location', description: 'Alder' },
    { id: 'child-of-alder', dimensionId: 'location', description: 'Child', parentId: 'alder' },
    { id: 'grandchild-of-alder', dimensionId: 'location', description: 'Grandchild', parentId: 'child-of-alder' },
    { id: 'birch', dimensionId: 'location', description: 'Birch' },
  ];
  const excludedBeneath = brick({ labels: 'location!=alder*', listensTo: ['shop'] });
  assert.equal(brickPartWithChoices(excludedBeneath, [shopChoice], { shop: 'child-of-alder' }, nodes), null, 'a child of a left-out value is left out');
  assert.equal(brickPartWithChoices(excludedBeneath, [shopChoice], { shop: 'grandchild-of-alder' }, nodes), null, 'a grandchild of a left-out value is left out');
  assert.equal(choiceLabelConflict(excludedBeneath, [shopChoice], { shop: 'child-of-alder' }, nodes), true);
  assert.equal(choiceLabelConflict(excludedBeneath, [shopChoice], { shop: 'grandchild-of-alder' }, nodes), true);
  assert.equal(brickPartWithChoices(excludedBeneath, [shopChoice], { shop: 'birch' }, nodes)?.labels, 'location=birch', 'another branch stays');
  assert.equal(brickPartWithChoices(excludedBeneath, [shopChoice], { shop: 'birch' }), null, 'without the tree it is not certain, so it does not fit');
  // an include clause with * accepts the descendants the tree confirms, and only those
  const includedBeneath = brick({ labels: 'location=alder*', listensTo: ['shop'] });
  assert.equal(brickPartWithChoices(includedBeneath, [shopChoice], { shop: 'child-of-alder' }, nodes)?.labels, 'location=child-of-alder*');
  assert.equal(brickPartWithChoices(includedBeneath, [shopChoice], { shop: 'grandchild-of-alder' }, nodes)?.labels, 'location=grandchild-of-alder');
  assert.equal(brickPartWithChoices(includedBeneath, [shopChoice], { shop: 'birch' }, nodes), null);
  assert.equal(brickPartWithChoices(includedBeneath, [shopChoice], { shop: 'unknown' }, nodes), null, 'a value the tree does not have is not certain');
});

test('a picked value with values under it asks for A*, a leaf stays A, and the brick own filter is never widened', () => {
  const nodes = [
    { id: 'shop-a', dimensionId: 'location', description: 'Shop A' },
    { id: 'unit-1', dimensionId: 'location', description: 'Unit 1', parentId: 'shop-a' },
    { id: 'unit-2', dimensionId: 'location', description: 'Unit 2', parentId: 'shop-a' },
    { id: 'shop-b', dimensionId: 'location', description: 'Shop B' },
  ];
  const free = brick({ labels: '', listensTo: ['shop'] });
  assert.equal(brickPartWithChoices(free, [shopChoice], { shop: 'shop-a' }, nodes)?.labels, 'location=shop-a*', 'a parent asks for itself and its units');
  assert.equal(brickPartWithChoices(free, [shopChoice], { shop: 'unit-1' }, nodes)?.labels, 'location=unit-1', 'a leaf stays exact');
  assert.equal(brickPartWithChoices(free, [shopChoice], { shop: 'shop-a' })?.labels, 'location=shop-a', 'without the tree a value has nothing known under it');
  // the brick's own `A*` filter keeps the whole shop, not only its own value
  const ownBeneath = brick({ labels: 'location=shop-a*', listensTo: ['shop'] });
  assert.equal(brickPartWithChoices(ownBeneath, [shopChoice], { shop: 'shop-a' }, nodes)?.labels, 'location=shop-a*');
  assert.equal(brickPartWithChoices(ownBeneath, [shopChoice], { shop: 'unit-1' }, nodes)?.labels, 'location=unit-1');
  // an exact include cannot say both `shop-a` and `shop-a*`: it does not fit
  const ownExact = brick({ labels: 'location=shop-a', listensTo: ['shop'] });
  assert.equal(brickPartWithChoices(ownExact, [shopChoice], { shop: 'shop-a' }, nodes), null, 'widening the brick own exact clause is refused');
  assert.equal(brickPartWithChoices(ownExact, [shopChoice], { shop: 'unit-1' }, nodes), null, 'a unit is outside the brick own exact clause');
  // an exclusion under the pick keeps both conditions
  const excludesUnit = brick({ labels: 'location!=unit-1', listensTo: ['shop'] });
  assert.equal(brickPartWithChoices(excludesUnit, [shopChoice], { shop: 'shop-a' }, nodes)?.labels, 'location=shop-a*;location!=unit-1');
  const excludesShop = brick({ labels: 'location!=shop-a', listensTo: ['shop'] });
  assert.equal(brickPartWithChoices(excludesShop, [shopChoice], { shop: 'shop-a' }, nodes)?.labels, 'location=shop-a*;location!=shop-a', 'the shop value is excluded but its units remain');
  const excludesSubtree = brick({ labels: 'location!=shop-a*', listensTo: ['shop'] });
  assert.equal(brickPartWithChoices(excludesSubtree, [shopChoice], { shop: 'shop-a' }, nodes), null, 'the whole shop is excluded');
  // two include conditions on one label cannot both be said
  const onlyUnit = brick({ labels: 'location=unit-1', listensTo: ['shop'] });
  assert.equal(brickPartWithChoices(onlyUnit, [shopChoice], { shop: 'shop-a' }, nodes), null, 'two includes on one label do not fit');
  assert.equal(choiceLabelConflict(onlyUnit, [shopChoice], { shop: 'shop-a' }, nodes), true);
});

test('entries requests cover parent accounts, the comparison period, cash basis and an as-of cut-off with no start date', () => {
  const accounts = [{ id: 'parent' }, { id: 'child', parentId: 'parent' }, { id: 'grand', parentId: 'child' }, { id: 'other' }];
  assert.deepEqual(accountFamily(accounts, 'parent'), ['parent', 'child', 'grand']);
  const part = { report: 'profit-and-loss', period: 'this-year' as const, compare: 'lastYear' as const, labels: 'location=alder', basis: 'cash' as const };
  const requests = entriesRequests(part, ['child'], 'w1', '2026-12-27');
  assert.equal(requests.length, 2);
  assert.equal(requests[0].which, 'now');
  assert.equal(requests[1].which, 'earlier');
  const now = new URL(requests[0].path, 'https://x.test').searchParams;
  assert.equal(now.get('accountId'), 'child');
  assert.equal(now.get('startDate'), '2026-01-01');
  assert.equal(now.get('endDate'), '2026-12-31');
  assert.equal(now.get('basis'), 'cash');
  assert.equal(now.get('labels'), 'location=alder');
  assert.equal(new URL(requests[1].path, 'https://x.test').searchParams.get('startDate'), '2025-01-01');
  // a report at a date sends no startDate and its heading has none either
  const asOf = { report: 'balance-sheet', period: 'this-year' as const, compare: 'none' as const, labels: '' };
  const single = entriesRequest(asOf, 'parent', 'w1', '2026-12-27');
  assert.deepEqual(single.period, { endDate: '2026-12-31' });
  assert.equal(new URL(single.path, 'https://x.test').searchParams.get('startDate'), null);
  assert.equal(entriesRequests(asOf, ['parent'], 'w1', '2026-12-27').length, 1);
});

test('checkChoice checks a label id against the real labels of these books, including a label a person made', () => {
  const customId = 'owner-made-label-with-more-than-thirty-two-characters';
  const context = { labelIds: ['location', customId], labelValues: { [customId]: ['unit-a', 'unit-b'] } };
  const custom = { id: 'pick', name: 'Unit', value: 'unit-a', sets: 'label' as const, label: customId };
  assert.ok(checkChoice(custom, context), 'a long custom label id is accepted when these books have it');
  assert.equal(checkChoice({ ...custom, label: 'location' }, context), null, 'an unknown label id is refused');
  assert.equal(checkChoice({ ...custom, value: 'unit-gone' }, context), null, 'a value these books do not have is refused');
  assert.ok(checkChoice({ ...custom, value: LABEL_ALL_VALUE }, context), 'All is allowed');
});


test('a copied link keeps every brick field, and old links with fewer fields keep working', () => {
  const page = { name: 'Every field', parts: [{
    report: 'profit-and-loss', period: { startDate: '2026-01-01', endDate: '2026-03-31' }, compare: 'lastYear' as const,
    labels: 'location=alder', basis: 'cash' as const, account: 'shop-electricity', vendor: 'vendor-contractor',
  }] };
  const link = ownPageLink(page, 'w1', 'https://books.test/reports');
  const read = ownPageFromLink(new URL(link).search);
  assert.ok(read && read !== 'invalid');
  assert.deepEqual(read.page, page, 'every field of the brick goes into the link and comes back');
  assert.deepEqual(Object.keys(read.page.parts[0]).sort(), ['account', 'basis', 'compare', 'labels', 'period', 'report', 'vendor']);
  const fromRecipe = recipeFromLink(new URL(link).search);
  assert.ok(fromRecipe && fromRecipe !== 'invalid');
  assert.deepEqual(fromRecipe.recipe.bricks[0], {
    id: 'r1', kind: 'report', report: 'profit-and-loss', period: { startDate: '2026-01-01', endDate: '2026-03-31' },
    compare: 'lastYear', labels: 'location=alder', basis: 'cash', account: 'shop-electricity', vendor: 'vendor-contractor',
  });
  assert.equal(fromRecipe.recipe.version, RECIPE_VERSION_WITH_ROW_FIELDS);
  const old = ownPageFromLink('?report=my-pages&books=w1&page=Old&part=profit-and-loss~this-month~none~location%3Dalder');
  assert.ok(old && old !== 'invalid');
  assert.deepEqual(old.page.parts[0], { report: 'profit-and-loss', period: 'this-month', compare: 'none', labels: 'location=alder' });
});

test('a page with basis, account or vendor is saved as the newer version, and the reader of main keeps it', () => {
  const checked = checkRecipe(recipe({ id: 'page-row', name: 'One row', bricks: [brick({ account: 'shop-electricity', basis: 'cash' })] }));
  assert.equal(checked?.version, RECIPE_VERSION_WITH_ROW_FIELDS);
  assert.equal(checked?.version, 4);
  const stored = withRecipe(null, checked!);
  assert.ok('text' in stored);
  const outer = JSON.parse(stored.text) as { version: number; pages: Array<Record<string, unknown>> };
  assert.equal(outer.version, RECIPE_VERSION);
  assert.equal(outer.pages[0].version, 4, 'the stored row says version 4');
  // the reader of main knows version 2 only: item version > 2 is kept byte for byte as newer, never dropped
  const mine: unknown[] = []; const newer: unknown[] = [];
  for (const item of outer.pages) {
    const v = (item as { version?: unknown }).version;
    if (v === undefined || v === 2) mine.push(item);
    else if (typeof v === 'number' && v > 2) newer.push(item);
  }
  assert.equal(mine.length, 0);
  assert.equal(newer.length, 1);
  assert.deepEqual(newer[0], outer.pages[0]);
  assert.deepEqual(parseRecipeStore(stored.text).recipes.map(r => r.name), ['One row']);
});


test('entries behind an account figure take only that account when the report row holds its own amount, never the family', () => {
  const accounts = [{ id: 'parent' }, { id: 'child', parentId: 'parent' }, { id: 'grand', parentId: 'child' }];
  assert.deepEqual(ACCOUNT_FAMILY_ROW_REPORTS, [], 'no account-row report adds the accounts under the parent to its row');
  for (const report of ['profit-and-loss', 'balance-sheet', 'trial-balance', 'general-ledger', 'budget-vs-actual']) {
    assert.deepEqual(figureAccounts(report, 'parent', accounts), ['parent'], `${report}: a parent row asks only for the parent`);
    assert.deepEqual(figureAccounts(report, 'child', accounts), ['child'], `${report}: a child row asks only for the child`);
  }
});

test('each report with a party is on the customer or vendor list, and sales-by-customer opens a customer', () => {
  assert.deepEqual([...CUSTOMER_PARTY_REPORTS], ['ar-aging-summary', 'open-invoices', 'sales-by-customer']);
  assert.deepEqual([...VENDOR_PARTY_REPORTS], ['ap-aging-summary', 'open-bills', 'expenses-by-vendor']);
  for (const report of CUSTOMER_PARTY_REPORTS) assert.equal(partyRecordType(report), 'customer', report);
  for (const report of VENDOR_PARTY_REPORTS) assert.equal(partyRecordType(report), 'vendor', report);
  assert.equal(partyRecordType('sales-by-customer'), 'customer');
  assert.equal(partyRecordType('profit-and-loss'), null);
  for (const id of Object.keys(OWN_PAGE_REPORTS)) {
    if (CUSTOMER_PARTY_REPORTS.includes(id) || VENDOR_PARTY_REPORTS.includes(id)) continue;
    assert.equal(partyRecordType(id), null, `${id} is not on a party list`);
  }
});

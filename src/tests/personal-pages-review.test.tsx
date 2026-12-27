import './helpers/dom';
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { act, cleanup, renderHook } from '@testing-library/react';
import { useOwnPages, type OwnPagesRemoveResult, type OwnPagesResult } from '../hooks/useOwnPages';
import { setComponentWorkspace } from './helpers/componentFixtures';
import { useAuthStore } from '../stores/useAuthStore';
import {
  MAX_STORED, legacyOwnPagesKey, ownPageFromLink, ownPagesKey, pageIdFor, parseOwnPages, parseRecipeStore,
  recipeFromLink, recipeProblems, removeRecipe, withRecipe, type OwnPage, type OwnPagePart, type PageRecipe, type RecipeBrick, type RecipeChoice,
} from '../lib/ownPages';
import { applyLayout, belongsTo, coversKey, isSavedWork, isSyncedKey, snapshotLayout } from '../lib/layoutPreferences';

const authBefore = useAuthStore.getState();
afterEach(() => { cleanup(); localStorage.clear(); useAuthStore.setState(authBefore, true); });

function mount() {
  const hook = renderHook(() => useOwnPages());
  return {
    get pages() { return hook.result.current.pages; },
    get newer() { return hook.result.current.newer; },
    save(page: OwnPage, replaces?: string): OwnPagesResult {
      let result!: OwnPagesResult;
      act(() => { result = hook.result.current.save(page, replaces); });
      return result;
    },
    remove(name: string): OwnPagesRemoveResult {
      let result!: OwnPagesRemoveResult;
      act(() => { result = hook.result.current.remove(name); });
      return result;
    },
  };
}
let seen: ReturnType<typeof mount>;
const save = (page: OwnPage, replaces?: string): OwnPagesResult => seen.save(page, replaces);
const remove = (name: string): OwnPagesRemoveResult => seen.remove(name);

const part = (over: Partial<OwnPagePart> = {}): OwnPagePart => ({ report: 'profit-and-loss', period: 'this-month', compare: 'none', labels: '', ...over });
const brick = (over: Partial<RecipeBrick> = {}): RecipeBrick => ({
  id: 'r1', kind: 'report', report: 'profit-and-loss', period: 'this-month', compare: 'none', labels: '', ...over,
});
const recipe = (over: Partial<PageRecipe> = {}): PageRecipe => ({
  version: 2, id: 'page-one', name: 'One', layer: 'person', bricks: [brick()], choices: [], ...over,
});
const keys = () => ({
  oldKey: legacyOwnPagesKey('test-user', 'component-workspace'),
  newKey: ownPagesKey('test-user', 'component-workspace'),
});

test('review 1: a version 1 page with Jobs < 5t and project=<Small jobs> stays after another page is saved', () => {
  setComponentWorkspace();
  const { oldKey, newKey } = keys();
  const kept: OwnPage = { name: 'Jobs < 5t', parts: [part({ labels: 'project=<Small jobs>' })] };
  const other: OwnPage = { name: 'B', parts: [part({ report: 'balance-sheet' })] };
  localStorage.setItem(oldKey, JSON.stringify({ version: 1, pages: [kept, other] }));
  seen = mount();
  assert.deepEqual(seen.pages.map(p => p.name), ['Jobs < 5t', 'B']);

  assert.deepEqual(save({ name: 'C', parts: [part({ report: 'cash-flow-statement' })] }), { ok: true });
  cleanup();
  seen = mount();
  assert.deepEqual(seen.pages.map(p => p.name), ['Jobs < 5t', 'B', 'C']);
  assert.deepEqual(seen.pages.find(p => p.name === 'Jobs < 5t'), kept);
  const stored = parseRecipeStore(localStorage.getItem(newKey));
  assert.equal(stored.recipes.length, 3);
  assert.equal(stored.recipes[0].bricks[0].labels, 'project=<Small jobs>');
});

test('review 2: a version 3 store keeps every page and outer field byte for byte, including < and no name', () => {
  setComponentWorkspace();
  const { newKey } = keys();
  const futureA = { name: 'Future <page>', madeBy: 4, bricks: [{ id: 'x1', kind: 'sheet' }] };
  const futureB = { bricks: [{ id: 'x2', kind: 'formula' }] };
  const outer = { version: 3, pages: [futureA, futureB], extra: { keep: 'me' }, writtenBy: 'a newer program' };
  localStorage.setItem(newKey, JSON.stringify(outer));
  seen = mount();
  assert.deepEqual(seen.pages, []);
  assert.deepEqual(seen.newer, ['Future <page>', '']);

  assert.deepEqual(save({ name: 'Today', parts: [part()] }), { ok: true });
  const after = JSON.parse(localStorage.getItem(newKey)!) as { version: number; pages: unknown[]; extra: { keep: string }; writtenBy: string };
  assert.equal(after.version, 3);
  assert.deepEqual(after.extra, { keep: 'me' });
  assert.equal(after.writtenBy, 'a newer program');
  assert.equal(JSON.stringify(after.pages.slice(0, 2)), JSON.stringify([futureA, futureB]), 'newer pages stay byte for byte');
  cleanup();
  seen = mount();
  assert.deepEqual(seen.pages.map(p => p.name), ['Today']);
  assert.deepEqual(seen.newer, ['Future <page>', '']);

  assert.deepEqual(save({ name: 'Second', parts: [part()] }), { ok: true });
  cleanup();
  seen = mount();
  assert.deepEqual(seen.pages.map(p => p.name), ['Today', 'Second']);
  const again = JSON.parse(localStorage.getItem(newKey)!) as { version: number; pages: unknown[]; extra: { keep: string } };
  assert.equal(again.version, 3);
  assert.equal(JSON.stringify(again.pages.slice(0, 2)), JSON.stringify([futureA, futureB]));
});

test('review 3: editing, removing and Undo change only what the person changed: layer, choice, second brick and place stay', () => {
  setComponentWorkspace();
  const { newKey } = keys();
  const choices: RecipeChoice[] = [{ id: 'period', name: 'Period', values: ['this-month', 'last-year'], value: 'this-month' }];
  const shared: PageRecipe = recipe({
    id: 'page-shared', name: 'Shared page', layer: 'company', choices,
    bricks: [
      brick({ id: 'r1', listensTo: ['period'], compare: 'lastYear' }),
      { id: 'n1', kind: 'number', listensTo: ['period'] },
      brick({ id: 'r2', report: 'balance-sheet', period: 'this-year', dependsOn: ['r1'] }),
    ],
  });
  localStorage.setItem(newKey, JSON.stringify({ version: 2, pages: [recipe({ id: 'page-other', name: 'Other page' }), shared] }));
  seen = mount();
  assert.deepEqual(seen.pages.map(p => p.name), ['Other page', 'Shared page']);

  assert.deepEqual(save({
    name: 'Shared page renamed',
    parts: [
      part({ period: 'last-year', compare: 'previous' }),
      part({ report: 'balance-sheet', period: 'this-year' }),
    ],
  }, 'Shared page'), { ok: true });
  const editedStore = parseRecipeStore(localStorage.getItem(newKey));
  assert.deepEqual(editedStore.recipes.map(r => r.name), ['Other page', 'Shared page renamed']);
  const edited = editedStore.recipes[1];
  assert.equal(edited.id, 'page-shared');
  assert.equal(edited.layer, 'company');
  assert.deepEqual(edited.choices, choices);
  assert.equal(edited.bricks.length, 3);
  assert.ok(edited.bricks.some(b => b.id === 'n1' && b.kind === 'number'));
  const first = edited.bricks.find(b => b.id === 'r1');
  const second = edited.bricks.find(b => b.id === 'r2');
  assert.ok(first?.kind === 'report' && first.report === 'profit-and-loss' && first.period === 'last-year' && first.compare === 'previous');
  assert.deepEqual(first?.kind === 'report' ? first.listensTo : undefined, ['period']);
  assert.ok(second?.kind === 'report' && second.report === 'balance-sheet' && second.period === 'this-year');
  assert.deepEqual(second?.kind === 'report' ? second.dependsOn : undefined, ['r1']);

  const beforeRemove = localStorage.getItem(newKey)!;
  const removed = remove('Shared page renamed');
  assert.equal(removed.ok, true);
  if (!removed.ok) return;
  const without = parseRecipeStore(localStorage.getItem(newKey));
  assert.deepEqual(without.recipes.map(r => r.name), ['Other page']);
  assert.equal(without.recipes[0].id, 'page-other');
  cleanup();
  seen = mount();
  assert.deepEqual(seen.pages.map(p => p.name), ['Other page']);
  assert.equal(removed.undo(), true);
  assert.equal(localStorage.getItem(newKey), beforeRemove, 'Undo puts back the exact text and place');
  cleanup();
  seen = mount();
  assert.deepEqual(seen.pages.map(p => p.name), ['Other page', 'Shared page renamed']);
  assert.deepEqual(parseRecipeStore(localStorage.getItem(newKey)).recipes[1], edited);
});

test('review 4: rename A to B and make a new A: the new page gets its own id and both are kept', () => {
  setComponentWorkspace();
  const { newKey } = keys();
  localStorage.setItem(newKey, JSON.stringify({ version: 2, pages: [recipe({ id: 'page-old-a', name: 'A' })] }));
  seen = mount();
  assert.deepEqual(save({ name: 'B', parts: [part()] }, 'A'), { ok: true });
  let stored = parseRecipeStore(localStorage.getItem(newKey));
  assert.deepEqual(stored.recipes.map(r => [r.name, r.id]), [['B', 'page-old-a']]);

  assert.deepEqual(save({ name: 'A', parts: [part({ report: 'balance-sheet' })] }), { ok: true });
  stored = parseRecipeStore(localStorage.getItem(newKey));
  assert.deepEqual(stored.recipes.map(r => r.name), ['B', 'A']);
  const fresh = stored.recipes[1];
  assert.notEqual(fresh.id, 'page-old-a');
  assert.notEqual(fresh.id, pageIdFor('A'));
  assert.ok(!fresh.id.startsWith('legacy-'), 'a new page id does not come from its name');
  cleanup();
  seen = mount();
  assert.deepEqual(seen.pages.map(p => p.name), ['B', 'A']);
  assert.deepEqual(seen.pages[1], { name: 'A', parts: [part({ report: 'balance-sheet' })] });
});

test('review 5: the new key leaves the old key for the live program and both keys count as saved work', () => {
  setComponentWorkspace();
  const { oldKey, newKey } = keys();
  const oldPage: OwnPage = { name: 'Old page', parts: [part()] };
  const oldText = JSON.stringify({ version: 1, pages: [oldPage] });
  localStorage.setItem(oldKey, oldText);
  seen = mount();
  assert.deepEqual(seen.pages, [oldPage]);

  assert.deepEqual(save({ name: 'New page', parts: [part({ report: 'balance-sheet' })] }), { ok: true });
  assert.equal(localStorage.getItem(oldKey), oldText, 'the old key is left untouched');
  assert.ok(newKey.startsWith('ledgerflow:own-pages:v2:'));
  assert.deepEqual(parseOwnPages(localStorage.getItem(oldKey)).map(p => p.name), ['Old page'], 'the live program does not read the new key');
  assert.deepEqual(parseRecipeStore(localStorage.getItem(newKey)).recipes.map(r => r.name), ['Old page', 'New page']);

  for (const key of [oldKey, newKey]) {
    assert.ok(isSavedWork(key), key);
    assert.ok(isSyncedKey(key), key);
    assert.ok(belongsTo(key, 'test-user'), key);
    assert.ok(!belongsTo(key, 'another-user'), key);
  }
  const copy = snapshotLayout('test-user');
  assert.ok(copy && copy[oldKey] === oldText && typeof copy[newKey] === 'string');
});

test('smaller points: old pages and links keep impossible requests and say why', () => {
  const oldStore = {
    version: 1,
    pages: [{ name: 'Impossible', parts: [
      { report: 'budget-vs-actual', period: 'this-month', compare: 'none', labels: 'project=P1' },
      { report: 'ar-aging-summary', period: 'this-month', compare: 'previous', labels: '' },
    ] }],
  };
  const store = parseRecipeStore(JSON.stringify(oldStore));
  assert.equal(store.recipes.length, 1);
  assert.deepEqual(recipeProblems(store.recipes[0]).map(p => [p.brick.id, p.problem.reason]), [
    ['r1', 'labels-not-supported'], ['r2', 'compare-not-supported'],
  ]);
  const query = '?report=my-pages&books=w1&page=Impossible&part=budget-vs-actual~this-month~none~project%3DP1&part=ar-aging-summary~this-month~previous';
  const fromLink = ownPageFromLink(query);
  assert.ok(fromLink && fromLink !== 'invalid');
  assert.equal(fromLink.page.parts[0].labels, 'project=P1');
  assert.equal(fromLink.page.parts[1].compare, 'previous');
  const recipeLink = recipeFromLink(query);
  assert.ok(recipeLink && recipeLink !== 'invalid');
  assert.deepEqual(recipeProblems(recipeLink.recipe).map(p => p.problem.reason), ['labels-not-supported', 'compare-not-supported']);
});

test('new review 1: a profile from an older program without the new key never deletes the new pages here', () => {
  setComponentWorkspace();
  const { oldKey, newKey } = keys();
  localStorage.setItem(oldKey, JSON.stringify({ version: 1, pages: [{ name: 'Old', parts: [part()] }] }));
  seen = mount();
  assert.deepEqual(save({ name: 'Made today', parts: [part({ report: 'balance-sheet' })] }), { ok: true });
  localStorage.setItem(coversKey('test-user'), '1');
  const copy = snapshotLayout('test-user')!;
  assert.ok(newKey in copy);
  delete copy[newKey];
  assert.equal(applyLayout(copy, 'test-user'), false);
  assert.ok(localStorage.getItem(newKey) !== null, 'a missing new key does not delete the pages here');
  cleanup();
  seen = mount();
  assert.deepEqual(seen.pages.map(p => p.name), ['Old', 'Made today']);
});

test('new review 2: removing the first report keeps the balance sheet as r2 without house, and takes removed r1 out of dependsOn', () => {
  setComponentWorkspace();
  const { newKey } = keys();
  const choices: RecipeChoice[] = [{ id: 'house', name: 'House', values: ['main', 'side'], value: 'main' }];
  localStorage.setItem(newKey, JSON.stringify({ version: 2, pages: [recipe({
    id: 'page-one', name: 'One', choices,
    bricks: [
      brick({ id: 'r1', report: 'profit-and-loss', listensTo: ['house'] }),
      brick({ id: 'r2', report: 'balance-sheet', dependsOn: ['r1'] }),
      { id: 'n1', kind: 'number', dependsOn: ['r1'] },
    ],
  })] }));
  seen = mount();
  assert.deepEqual(save({ name: 'One', parts: [part({ report: 'balance-sheet' })] }, 'One'), { ok: true });
  const bricks = parseRecipeStore(localStorage.getItem(newKey)).recipes[0].bricks;
  assert.deepEqual(bricks.map(b => [b.id, b.kind]), [['r2', 'report'], ['n1', 'number']]);
  const r2 = bricks.find(b => b.id === 'r2');
  assert.ok(r2?.kind === 'report' && r2.report === 'balance-sheet');
  assert.equal(r2?.listensTo, undefined, 'the balance sheet does not take the profit and loss settings');
  assert.equal(r2?.dependsOn, undefined, 'the removed report is taken out of dependsOn');
  assert.equal(bricks.find(b => b.id === 'n1')?.dependsOn, undefined);
});

test('smaller points: Undo after a later save puts the removed page back and keeps the new page', () => {
  setComponentWorkspace();
  const { newKey } = keys();
  seen = mount();
  assert.deepEqual(save({ name: 'A', parts: [part()] }), { ok: true });
  assert.deepEqual(save({ name: 'B', parts: [part({ report: 'balance-sheet' })] }), { ok: true });
  const removed = remove('A');
  assert.equal(removed.ok, true);
  if (!removed.ok) return;
  assert.deepEqual(save({ name: 'C', parts: [part({ report: 'cash-flow-statement' })] }), { ok: true });
  cleanup();
  seen = mount();
  assert.deepEqual(seen.pages.map(p => p.name), ['B', 'C']);
  assert.equal(removed.undo(), true);
  cleanup();
  seen = mount();
  assert.deepEqual(seen.pages.map(p => p.name), ['A', 'B', 'C']);
  assert.equal(parseRecipeStore(localStorage.getItem(newKey)).recipes.length, 3);
});

test('smaller points: 20 pages of 8 short parts fit; an over-size list still allows a remove that makes it smaller', () => {
  let raw: string | null = null;
  for (let i = 0; i < 20; i++) {
    const bricks = Array.from({ length: 8 }, (_, j) => brick({
      id: `r${j + 1}`, report: j % 2 ? 'balance-sheet' : 'profit-and-loss', period: j % 3 ? 'this-month' : 'this-year',
    }));
    const result = withRecipe(raw, recipe({ id: `page-${i}`, name: `Page ${i}`, bricks }));
    assert.ok('text' in result);
    raw = result.text;
  }
  assert.ok(raw !== null);
  assert.ok(raw.length < MAX_STORED, `20 pages of 8 parts are ${raw.length} characters`);
  assert.equal(parseRecipeStore(raw).recipes.length, 20);

  const label = `project=${'x'.repeat(280)}`;
  const bigPages = Array.from({ length: 12 }, (_, i) => recipe({
    id: `big-${i}`, name: `Big ${i}`,
    bricks: Array.from({ length: 8 }, (_, j) => brick({ id: `r${j + 1}`, labels: label })),
  }));
  const big = JSON.stringify({ version: 2, pages: bigPages });
  assert.ok(big.length > MAX_STORED);
  const shrunk = removeRecipe(big, 'big-0');
  assert.ok('text' in shrunk, 'removing a page is allowed when it makes the text smaller');
  assert.ok(shrunk.text.length < big.length);
  assert.ok(shrunk.text.length > MAX_STORED, 'what is left is still over the limit');
});

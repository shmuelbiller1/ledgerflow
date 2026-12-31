/**
 * D-60: perf/budgets.json times the 20 main screens; each names a real screen address, and the browser spec
 * (e2e/screen-speed.spec.ts) prints a GitHub warning — never a failure — for a screen over its budget.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { validateBudgets } from '../../scripts/check-perf-budgets.mjs';
import { screenBudgetProblems, screenBudgets, screenSpeedReport } from '../../scripts/screen-speed.mjs';

const budgets = JSON.parse(fs.readFileSync('perf/budgets.json', 'utf8'));

describe('D-60 screen speed budgets', () => {
  it('20 screens, each with an address the app opens, a budget, and no address twice', () => {
    const screens = screenBudgets(budgets);
    assert.equal(screens.length, 20);
    assert.deepEqual(screenBudgetProblems(budgets), []);
    assert.deepEqual(validateBudgets(budgets), [], 'the D-27 checker still reads the file');
    // every address is a screen in the registry (src/config/registry.tsx), so the spec cannot time a page that does not exist
    const registry = fs.readFileSync('src/config/registry.tsx', 'utf8');
    for (const screen of screens) assert.ok(registry.includes(`'${screen.tab}': lazy(`), `${screen.name}: /#${screen.tab} is not a screen`);
    assert.deepEqual(screens.slice(0, 9).map(screen => screen.name), ['overview', 'transactions', 'sales', 'purchases', 'reports', 'banking', 'reconciliation', 'monthEndClose', 'settings'], 'the first nine keep their names and budgets');
    assert.deepEqual(screens.slice(0, 9).map(screen => screen.budgetMs), [800, 600, 600, 600, 600, 500, 800, 600, 400]);
  });

  it('refuses a missing or repeated address and a budget that is not positive', () => {
    const broken = structuredClone(budgets);
    broken.budgets.screens.sales.tab = 'Sales page';
    broken.budgets.screens.purchases.tab = 'transactions';
    broken.budgets.screens.reports.firstRenderMs = 0;
    delete broken.budgets.screens.settings.tab;
    const problems = screenBudgetProblems(broken);
    assert.equal(problems.length, 4);
    assert.ok(problems.some(p => /screens\.sales\.tab must be/.test(p)));
    assert.ok(problems.some(p => /screens\.purchases\.tab "transactions" is timed twice/.test(p)));
    assert.ok(problems.some(p => /screens\.reports\.firstRenderMs/.test(p)));
    assert.ok(problems.some(p => /screens\.settings\.tab must be/.test(p)));
  });

  it('logs every screen and warns only for one over its budget', () => {
    const { lines, warnings } = screenSpeedReport([
      { name: 'sales', tab: 'sales', budgetMs: 600, measuredMs: 412.4 },
      { name: 'inventory', tab: 'inventory', budgetMs: 600, measuredMs: 600 },
      { name: 'reports', tab: 'reports', budgetMs: 600, measuredMs: 912.6 },
    ]);
    assert.deepEqual(lines, [
      '[screen-speed] sales /#sales 412 ms (budget 600 ms)',
      '[screen-speed] inventory /#inventory 600 ms (budget 600 ms)',
      '[screen-speed] reports /#reports 913 ms (budget 600 ms) OVER',
    ]);
    assert.deepEqual(warnings, ['::warning title=Screen speed (D-60)::reports (/#reports) drew in 913 ms, over its 600 ms budget in perf/budgets.json']);
  });

  it('the browser spec warns and does not fail on a slow screen', () => {
    const spec = fs.readFileSync('e2e/screen-speed.spec.ts', 'utf8');
    assert.match(spec, /screenBudgets\(budgets\)/);
    assert.match(spec, /screenSpeedReport\(/);
    assert.doesNotMatch(spec, /toBeLessThan(OrEqual)?\(screen\.budgetMs/, 'a budget is a warning, not an assertion');
  });

  it('the time is taken inside the page when the heading shows, not when the runner asks for the clock', () => {
    const spec = fs.readFileSync('e2e/screen-speed.spec.ts', 'utf8');
    assert.match(spec, /addInitScript\(/, 'set up on every fresh document');
    assert.match(spec, /new MutationObserver\(look\)/);
    assert.match(spec, /__screenHeadingAt = performance\.now\(\)/);
    assert.doesNotMatch(spec, /evaluate\(\(\) => performance\.now\(\)\)/, 'reading the clock after the visibility poll adds its delay');
  });
});

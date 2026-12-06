// D-60: page load for the 20 main screens. perf/budgets.json `budgets.screens` names each screen's
// address (`tab`, opened as /#tab), the level-1 heading that means it has drawn (`heading`; none: the
// first level-1 heading in #main-content) and its budget (`firstRenderMs`). e2e/screen-speed.spec.ts
// times each screen and uses these helpers to record the numbers and to print a GitHub warning — never
// a failure — for a screen over its budget. Plain Node so the unit test needs no browser.

const TAB = /^[a-z][a-z-]*$/;

/**
 * The screens to time, in the file's order.
 * @param {{ budgets?: { screens?: Record<string, { firstRenderMs?: unknown, tab?: unknown, heading?: unknown }> } }} file
 * @returns {Array<{ name: string, tab: string, heading: string | null, budgetMs: number }>}
 */
export function screenBudgets(file) {
  const screens = file?.budgets?.screens || {};
  return Object.entries(screens).map(([name, screen]) => ({
    name,
    tab: String(screen?.tab ?? ''),
    heading: typeof screen?.heading === 'string' && screen.heading ? screen.heading : null,
    budgetMs: Number(screen?.firstRenderMs),
  }));
}

/** Problems with the screen list: each needs a real address and a positive budget, and no address twice. */
export function screenBudgetProblems(file) {
  const problems = [];
  const seen = new Set();
  for (const screen of screenBudgets(file)) {
    if (!TAB.test(screen.tab)) problems.push(`budgets.screens.${screen.name}.tab must be the screen's address, like "general-ledger"`);
    else if (seen.has(screen.tab)) problems.push(`budgets.screens.${screen.name}.tab "${screen.tab}" is timed twice`);
    seen.add(screen.tab);
    if (!Number.isFinite(screen.budgetMs) || screen.budgetMs <= 0) problems.push(`budgets.screens.${screen.name}.firstRenderMs must be a positive number of milliseconds`);
  }
  return problems;
}

/**
 * One line per screen for the log, and a GitHub warning annotation for each screen over its budget.
 * @param {Array<{ name: string, tab: string, budgetMs: number, measuredMs: number }>} results
 */
export function screenSpeedReport(results) {
  const lines = results.map(r => `[screen-speed] ${r.name} /#${r.tab} ${Math.round(r.measuredMs)} ms (budget ${r.budgetMs} ms)${r.measuredMs > r.budgetMs ? ' OVER' : ''}`);
  const warnings = results
    .filter(r => r.measuredMs > r.budgetMs)
    .map(r => `::warning title=Screen speed (D-60)::${r.name} (/#${r.tab}) drew in ${Math.round(r.measuredMs)} ms, over its ${r.budgetMs} ms budget in perf/budgets.json`);
  return { lines, warnings };
}

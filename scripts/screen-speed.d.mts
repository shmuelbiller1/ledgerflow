// Types for scripts/screen-speed.mjs (D-60), so the unit test and the browser spec import it typed.
export interface ScreenBudget { name: string; tab: string; heading: string | null; budgetMs: number }
export interface ScreenSpeedResult { name: string; tab: string; budgetMs: number; measuredMs: number }
export function screenBudgets(file: unknown): ScreenBudget[];
export function screenBudgetProblems(file: unknown): string[];
export function screenSpeedReport(results: ScreenSpeedResult[]): { lines: string[]; warnings: string[] };

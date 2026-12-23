import { defineArea } from '../area';
import en from '../en/screen-planning-budgets.json';

/**
 * I18N-2: the screen-planning-budgets rows (51 of them), moved out of the TypeScript file that used to hold them
 * and into `src/locales/{en,he}/screen-planning-budgets.json`. Naming the area here puts its English column in the
 * page with the screens that show it, so every row is `t('<id>')` from now on.
 */
export const screenPlanningBudgets = defineArea('screen-planning-budgets', en);

import { defineArea } from '../area';
import en from '../en/reports-main.json';

/**
 * I18N-2: the reports-main rows (467 of them), moved out of the TypeScript file that used to hold them
 * and into `src/locales/{en,he}/reports-main.json`. Naming the area here puts its English column in the
 * page with the screens that show it, so every row is `t('<id>')` from now on.
 */
export const reportsMain = defineArea('reports-main', en);

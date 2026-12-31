import { defineArea } from '../area';
import en from '../en/reports-more8.json';

/**
 * I18N-2: the reports-more8 rows (22 of them), moved out of the TypeScript file that used to hold them
 * and into `src/locales/{en,he}/reports-more8.json`. Naming the area here puts its English column in the
 * page with the screens that show it, so every row is `t('<id>')` from now on.
 */
export const reportsMore8 = defineArea('reports-more8', en);

import { defineArea } from '../area';
import en from '../en/reports-more7.json';

/**
 * I18N-2: the reports-more7 rows (93 of them), moved out of the TypeScript file that used to hold them
 * and into `src/locales/{en,he}/reports-more7.json`. Naming the area here puts its English column in the
 * page with the screens that show it, so every row is `t('<id>')` from now on.
 */
export const reportsMore7 = defineArea('reports-more7', en);

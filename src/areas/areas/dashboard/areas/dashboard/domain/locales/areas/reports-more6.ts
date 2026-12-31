import { defineArea } from '../area';
import en from '../en/reports-more6.json';

/**
 * I18N-2: the reports-more6 rows (665 of them), moved out of the TypeScript file that used to hold them
 * and into `src/locales/{en,he}/reports-more6.json`. Naming the area here puts its English column in the
 * page with the screens that show it, so every row is `t('<id>')` from now on.
 */
export const reportsMore6 = defineArea('reports-more6', en);

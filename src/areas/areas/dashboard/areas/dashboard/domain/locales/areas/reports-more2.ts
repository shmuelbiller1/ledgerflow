import { defineArea } from '../area';
import en from '../en/reports-more2.json';

/**
 * I18N-2: the reports-more2 rows (510 of them), moved out of the TypeScript file that used to hold them
 * and into `src/locales/{en,he}/reports-more2.json`. Naming the area here puts its English column in the
 * page with the screens that show it, so every row is `t('<id>')` from now on.
 */
export const reportsMore2 = defineArea('reports-more2', en);

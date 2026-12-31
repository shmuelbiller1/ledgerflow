import { defineArea } from '../area';
import en from '../en/reports-r11.json';

/**
 * I18N-2: the reports-r11 rows (40 of them), moved out of the TypeScript file that used to hold them
 * and into `src/locales/{en,he}/reports-r11.json`. Naming the area here puts its English column in the
 * page with the screens that show it, so every row is `t('<id>')` from now on.
 */
export const reportsR11 = defineArea('reports-r11', en);

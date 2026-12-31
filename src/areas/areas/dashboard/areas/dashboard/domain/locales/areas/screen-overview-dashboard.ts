import { defineArea } from '../area';
import en from '../en/screen-overview-dashboard.json';

/**
 * I18N-2: the screen-overview-dashboard rows (28 of them), moved out of the TypeScript file that used to hold them
 * and into `src/locales/{en,he}/screen-overview-dashboard.json`. Naming the area here puts its English column in the
 * page with the screens that show it, so every row is `t('<id>')` from now on.
 */
export const screenOverviewDashboard = defineArea('screen-overview-dashboard', en);

import { defineArea } from '../area';
import en from '../en/onboarding.json' with { type: 'json' };

/**
 * I18N-2: the onboarding rows (71 of them), moved out of the TypeScript file that used to hold them
 * and into `src/locales/{en,he}/onboarding.json`. Naming the area here puts its English column in the
 * page with the screens that show it, so every row is `t('<id>')` from now on.
 */
export const onboarding = defineArea('onboarding', en);

import type { ScreenTranslationBundle } from '../../lib/i18n/screenTranslations';
import { BASE_SCREEN_TRANSLATION_TABLE, withScreenTextParts } from '../../lib/i18n/baseScreenTranslations';
import { SCREEN_TEXT_PARTS } from '../../lib/i18n/screens';

export { withScreenTextParts } from '../../lib/i18n/baseScreenTranslations';
export { screenTextPartsFile } from '../../../scripts/screen-text-coverage';

/**
 * G-6 / G-22: all 12 screens' translation tables with every per-screen module (`screens/`) joined to its bundle —
 * what the translation guards check and what the build writes for the Accessibility & language panel. The app
 * itself never imports this file (it lives with the tests): a screen imports only its own module, and the panel reads
 * the base tables (baseScreenTranslations.ts) plus `screen-text-parts.json` (scripts/screen-text-coverage.ts).
 */
export const SCREEN_TRANSLATION_TABLE: readonly ScreenTranslationBundle[] = withScreenTextParts(BASE_SCREEN_TRANSLATION_TABLE, SCREEN_TEXT_PARTS);

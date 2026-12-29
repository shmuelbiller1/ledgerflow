/**
 * The one instruction text for the setup window, Flo in the chat and a connected outside AI.
 * The words live in one place, src/locales/en/setup-instructions.json; in the server build they travel compressed.
 */
// Six companies are tested through all three doors in src/tests/setup-plan-six-companies.test.ts.
// The measured first setup uses 2 requests and 0 evidence papers (0 proposals).
import { setupInstructionsWords } from '../../../locales/areas/setup-instructions';

export const SETUP_INSTRUCTIONS = setupInstructionsWords.t('instructions', undefined, 'en');

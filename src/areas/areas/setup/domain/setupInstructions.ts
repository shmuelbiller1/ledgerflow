/**
 * The one instruction text for the setup window, Flo in the chat and a connected outside AI.
 * The words live in one place, src/locales/en/setup-instructions.json; in the server build they travel compressed.
 */
// Six companies are tested through all three doors in src/tests/setup-plan-six-companies.test.ts.
// The measured first setup uses 2 requests, 0 evidence papers and 0 proposals; approval adds no request or paper.
import { setupInstructionsWords } from '../../../locales/areas/setup-instructions';

export const SETUP_INSTRUCTIONS = setupInstructionsWords.t('instructions', undefined, 'en');

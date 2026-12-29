/**
 * The one instruction text for the setup window, Flo in the chat and a connected outside AI.
 * The words live in one place, src/locales/en/setup-instructions.json; in the server build they travel compressed.
 */
import { setupInstructionsWords } from '../../../locales/areas/setup-instructions';

export const SETUP_INSTRUCTIONS = setupInstructionsWords.t('instructions', undefined, 'en');

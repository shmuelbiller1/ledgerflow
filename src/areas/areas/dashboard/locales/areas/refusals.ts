import en from '../en/refusals.json';
import { defineArea } from '../area';

/**
 * Refusal-code words for the plan-capacity gates (CR6 / CR9).
 *
 * The English column is imported here; the Hebrew column is registered by `refusalCodeWords.ts`,
 * because those words load together in that background chunk.
 */
export const refusals = defineArea('refusals', en);

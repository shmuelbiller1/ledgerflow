import en from '../en/refusals.json';
import { defineArea } from '../area';

/**
 * Refusal-code words for the payment-volume gate (CR6 / CR9). English is imported here; Hebrew is
 * registered by `refusalCodeWords.ts`, because those words load together in that background chunk.
 */
export const refusals = defineArea('refusals', en);

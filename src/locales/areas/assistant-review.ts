import en from '../en/assistant-review.json';
import { defineArea } from '../area';

/**
 * Flo's editable review: the categories, selection preview, bulk edit bar, step editor and receipt
 * (SBX-1). `assistantText.ts` maps the screens' English wording to these rows.
 */
export const assistantReview = defineArea('assistant-review', en);

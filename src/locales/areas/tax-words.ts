import en from '../en/tax-words.json' with { type: 'json' };
import { defineArea } from '../area';

export const taxWordsWords = defineArea('tax-words', en);

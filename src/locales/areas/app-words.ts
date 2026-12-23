import en from '../en/app-words.json' with { type: 'json' };
import { defineArea } from '../area';

export const appWordsWords = defineArea('app-words', en);

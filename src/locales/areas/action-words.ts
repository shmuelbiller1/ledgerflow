import en from '../en/action-words.json' with { type: 'json' };
import { defineArea } from '../area';

export const actionWordsWords = defineArea('action-words', en);

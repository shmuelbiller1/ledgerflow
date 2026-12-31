import en from '../en/lenses.json' with { type: 'json' };
import { defineArea } from '../area';

export const lensesWords = defineArea('lenses', en);

import en from '../en/banking.json' with { type: 'json' };
import { defineArea } from '../area';

export const bankingWords = defineArea('banking', en);

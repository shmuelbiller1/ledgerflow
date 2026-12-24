import en from '../en/finance.json' with { type: 'json' };
import { defineArea } from '../area';

export const financeWords = defineArea('finance', en);

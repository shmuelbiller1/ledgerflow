import en from '../en/taxes.json' with { type: 'json' };
import { defineArea } from '../area';

export const taxesWords = defineArea('taxes', en);

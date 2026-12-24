import en from '../en/sales.json' with { type: 'json' };
import { defineArea } from '../area';

export const salesWords = defineArea('sales', en);

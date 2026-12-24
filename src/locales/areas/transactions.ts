import en from '../en/transactions.json' with { type: 'json' };
import { defineArea } from '../area';

export const transactionsWords = defineArea('transactions', en);

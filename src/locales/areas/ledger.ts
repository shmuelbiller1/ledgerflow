import en from '../en/ledger.json' with { type: 'json' };
import { defineArea } from '../area';

export const ledgerWords = defineArea('ledger', en);

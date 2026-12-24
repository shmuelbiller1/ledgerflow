import en from '../en/statements.json' with { type: 'json' };
import { defineArea } from '../area';

export const statementsWords = defineArea('statements', en);

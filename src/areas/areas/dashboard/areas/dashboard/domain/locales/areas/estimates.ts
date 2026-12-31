import en from '../en/estimates.json' with { type: 'json' };
import { defineArea } from '../area';

export const estimatesWords = defineArea('estimates', en);

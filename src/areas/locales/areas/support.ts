import en from '../en/support.json' with { type: 'json' };
import { defineArea } from '../area';

export const supportWords = defineArea('support', en);

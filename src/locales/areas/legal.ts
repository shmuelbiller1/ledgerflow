import en from '../en/legal.json' with { type: 'json' };
import { defineArea } from '../area';

export const legalWords = defineArea('legal', en);

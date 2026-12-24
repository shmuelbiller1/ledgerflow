import en from '../en/common.json' with { type: 'json' };
import { defineArea } from '../area';

export const commonWords = defineArea('common', en);

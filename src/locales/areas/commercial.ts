import en from '../en/commercial.json' with { type: 'json' };
import { defineArea } from '../area';

export const commercialWords = defineArea('commercial', en);

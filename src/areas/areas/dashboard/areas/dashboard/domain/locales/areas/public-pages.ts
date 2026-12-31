import en from '../en/public-pages.json' with { type: 'json' };
import { defineArea } from '../area';

export const publicPagesWords = defineArea('public-pages', en);

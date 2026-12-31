import en from '../en/help-articles.json' with { type: 'json' };
import { defineArea } from '../area';

export const helpArticlesWords = defineArea('help-articles', en);

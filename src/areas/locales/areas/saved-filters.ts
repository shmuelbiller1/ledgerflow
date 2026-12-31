import en from '../en/saved-filters.json' with { type: 'json' };
import { defineArea } from '../area';

export const savedFiltersWords = defineArea('saved-filters', en);

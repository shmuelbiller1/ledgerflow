import en from '../en/own-pages.json' with { type: 'json' };
import { defineArea } from '../area';

/** The words of a person's own pages, apart from the reports table so the personal pages change touches no open work. */
export const ownPagesWords = defineArea('own-pages', en);

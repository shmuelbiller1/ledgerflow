import en from '../en/books-words.json' with { type: 'json' };
import { defineArea } from '../area';

export const booksWords = /* @__PURE__ */ defineArea('books-words', en);

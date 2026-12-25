import en from '../en/books-shared.json' with { type: 'json' };
import { defineArea } from '../area';

/** The rows of the books' helpers that the server reads as well: only these travel in the server build. */
export const booksShared = /* @__PURE__ */ defineArea('books-shared', en);

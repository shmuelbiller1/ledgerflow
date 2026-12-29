import en from '../en/books-tools.json' with { type: 'json' };
import { defineArea } from '../area';

/**
 * The free text of the six explain-the-books tools — the note of each answer and the wording of its
 * reasons — as the table holds it. The tool code reads it through `readText`; no sentence is written
 * inside a tool.
 */
export const booksToolsWords = defineArea('books-tools', en);

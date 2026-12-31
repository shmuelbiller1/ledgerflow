import en from '../en/server-answers.json' with { type: 'json' };
import { defineArea } from '../area';

/**
 * Every sentence the server can refuse a request with, as the server writes it. Loaded only by `serverAnswerMatch.ts`,
 * and only for a person who reads the app in another language: the English column is what an answer is recognised by.
 */
export const serverAnswersWords = /* @__PURE__ */ defineArea('server-answers', en);

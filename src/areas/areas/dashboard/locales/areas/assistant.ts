import en from '../en/assistant.json';
import { defineArea } from '../area';

/**
 * Flo assistant: chat panel, draft review, memory settings, feedback and the server's refusals.
 *
 * The English column is imported here; the Hebrew column is registered by `assistantText.ts`, which
 * exposed it inline before this area existed, so synchronous callers keep working.
 */
export const assistant = defineArea('assistant', en);

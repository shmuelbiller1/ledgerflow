import en from '../en/setup-choices.json' with { type: 'json' };
import { defineArea } from '../area';

/** What the setup wizard's choices are called: months, kinds of business, chart templates. */
export const setupChoicesWords = defineArea('setup-choices', en);

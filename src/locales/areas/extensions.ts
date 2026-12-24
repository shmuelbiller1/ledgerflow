import en from '../en/extensions.json' with { type: 'json' };
import { defineArea } from '../area';

export const extensionsWords = defineArea('extensions', en);

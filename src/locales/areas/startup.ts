import en from '../en/startup.json' with { type: 'json' };
import { defineArea } from '../area';

export const startupWords = defineArea('startup', en);

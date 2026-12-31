import en from '../en/settings.json' with { type: 'json' };
import { defineArea } from '../area';

export const settingsWords = defineArea('settings', en);

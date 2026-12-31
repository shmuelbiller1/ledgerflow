import en from '../en/system.json' with { type: 'json' };
import { defineArea } from '../area';

export const systemWords = defineArea('system', en);

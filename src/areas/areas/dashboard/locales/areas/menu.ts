import en from '../en/menu.json' with { type: 'json' };
import { defineArea } from '../area';

export const menuWords = defineArea('menu', en);

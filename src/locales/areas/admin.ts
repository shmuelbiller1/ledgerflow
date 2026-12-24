import en from '../en/admin.json' with { type: 'json' };
import { defineArea } from '../area';

export const adminWords = defineArea('admin', en);

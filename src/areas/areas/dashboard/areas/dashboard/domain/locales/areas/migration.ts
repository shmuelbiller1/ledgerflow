import en from '../en/migration.json' with { type: 'json' };
import { defineArea } from '../area';

export const migrationWords = defineArea('migration', en);

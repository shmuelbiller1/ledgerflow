import en from '../en/actions.json' with { type: 'json' };
import { defineArea } from '../area';

export const actionsWords = defineArea('actions', en);

import en from '../en/activity.json' with { type: 'json' };
import { defineArea } from '../area';

export const activityWords = defineArea('activity', en);

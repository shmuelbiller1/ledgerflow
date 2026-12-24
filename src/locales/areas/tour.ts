import en from '../en/tour.json' with { type: 'json' };
import { defineArea } from '../area';

export const tourWords = defineArea('tour', en);

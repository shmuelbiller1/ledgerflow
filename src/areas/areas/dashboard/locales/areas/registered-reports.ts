import en from '../en/registered-reports.json' with { type: 'json' };
import { defineArea } from '../area';

export const registeredReportsWords = defineArea('registered-reports', en);

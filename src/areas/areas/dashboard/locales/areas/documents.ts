import en from '../en/documents.json' with { type: 'json' };
import { defineArea } from '../area';

export const documentsWords = defineArea('documents', en);

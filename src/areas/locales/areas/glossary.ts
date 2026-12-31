import en from '../en/glossary.json' with { type: 'json' };
import { defineArea } from '../area';

export const glossaryWords = defineArea('glossary', en);

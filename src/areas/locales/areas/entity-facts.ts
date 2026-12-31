import en from '../en/entity-facts.json' with { type: 'json' };
import { defineArea } from '../area';

export const entityFactsWords = defineArea('entity-facts', en);

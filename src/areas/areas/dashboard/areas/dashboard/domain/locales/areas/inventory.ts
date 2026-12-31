import en from '../en/inventory.json' with { type: 'json' };
import { defineArea } from '../area';

export const inventoryWords = defineArea('inventory', en);

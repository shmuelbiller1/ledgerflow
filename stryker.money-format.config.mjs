import { readFileSync } from 'node:fs';

const base = JSON.parse(readFileSync(new URL('./stryker.config.json', import.meta.url), 'utf8'));

/** Focused display/parser ratchet; leave the other financial mutation targets and their gates untouched. */
export default {
  ...base,
  mutate: ['src/lib/moneyFormat.ts'],
  thresholds: { high: 90, low: 85, break: 85 },
};

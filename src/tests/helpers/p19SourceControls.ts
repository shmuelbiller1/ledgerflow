import assert from 'node:assert/strict';
import fs from 'node:fs';
import { join } from 'node:path';

export const source = (relativePath: string) => fs.readFileSync(join(process.cwd(), relativePath), 'utf8');
export const hasShared = (relativePath: string, ...classes: string[]) => {
  const text = source(relativePath);
  for (const cls of classes) assert.match(text, new RegExp(`\\b${cls}\\b`), `${relativePath} must render ${cls}`);
  return text;
};
export const noOld = (relativePath: string, ...fragments: string[]) => {
  const text = source(relativePath);
  for (const fragment of fragments) assert.equal(text.includes(fragment), false, `${relativePath} still contains ${fragment}`);
};

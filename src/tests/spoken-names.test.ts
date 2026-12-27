/** A button is called what it does or what it says, never after the picture on it ("Loader2 action"). */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import * as icons from 'lucide-react';

test('no text is the name of an icon with "action" behind it', () => {
  const folder = 'src/locales/en';
  const found = readdirSync(folder).filter(file => file.endsWith('.json')).flatMap(file =>
    Object.entries(JSON.parse(readFileSync(`${folder}/${file}`, 'utf8')) as Record<string, unknown>)
      .filter(([, text]) => {
        const name = typeof text === 'string' ? /^([A-Z][A-Za-z]*\d*) action$/.exec(text)?.[1] : undefined;
        return name !== undefined && name in icons;
      })
      .map(([key, text]) => `${file}: ${key} = ${String(text)}`));
  assert.deepEqual(found, [], 'name the button by what it does, or leave out aria-label when it has words of its own');
});

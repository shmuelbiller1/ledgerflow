import './helpers/dom';
import { afterEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import React, { Suspense, useMemo } from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { defineArea } from '../locales/area';
import { isAreaLoaded } from '../locales/load';
import en from '../locales/en/dashboard.json' with { type: 'json' };
import he from '../locales/he/dashboard.json' with { type: 'json' };
import { setChosenLanguage } from '../locales/table';
import { screenLazy } from '../lib/screenLazy';
import { stateWord } from '../lib/stateWord';
import { statesWords } from '../locales/areas/states';

afterEach(() => { cleanup(); setChosenLanguage('en'); });

describe('a screen is first drawn with its words', () => {
  test('a list the screen keeps is in Hebrew from the first drawing', async () => {
    setChosenLanguage('he');
    const Screen = screenLazy(async () => {
      const words = defineArea('dashboard', en); // the screen's file brings its words
      assert.equal(isAreaLoaded('he', 'dashboard'), false, 'the Hebrew is still on its way');
      return { default: function Kept() { return <p>{useMemo(() => words.t('needsAttentionCard.needsAttention'), [])}</p>; } };
    });
    render(<Suspense fallback={null}><Screen /></Suspense>);
    await screen.findByText(he['needsAttentionCard.needsAttention']);
    assert.equal(screen.queryByText(en['needsAttentionCard.needsAttention']), null);
  });

  test('every screen loaded on demand waits: nothing uses the lazy of React itself', () => {
    const files = execFileSync('git', ['ls-files', 'src/*.ts', 'src/*.tsx'], { encoding: 'utf8' }).trim().split('\n')
      .filter(file => !file.startsWith('src/tests/') && file !== 'src/lib/screenLazy.ts');
    const own = files.filter(file => /\bReact\.lazy\(|import (?:React, )?\{[^}]*\blazy\b[^}]*\} from 'react'/.test(readFileSync(file, 'utf8')));
    assert.deepEqual(own, [], 'import { screenLazy as lazy } from lib/screenLazy');
  });
});

describe('a code of the books as a word', () => {
  test('English shows the code with spaces, Hebrew its row, and an unknown code is never hidden', async () => {
    assert.equal(stateWord('partially_paid'), 'partially paid');
    setChosenLanguage('he');
    const { loadAreaText } = await import('../locales/load');
    await loadAreaText('he', statesWords.name);
    assert.equal(stateWord('partially_paid'), 'שולם חלקית');
    assert.equal(stateWord('OWNER'), 'בעלים');
    assert.equal(stateWord('half_way'), 'half way');
    assert.equal(stateWord(undefined), '');
  });
});

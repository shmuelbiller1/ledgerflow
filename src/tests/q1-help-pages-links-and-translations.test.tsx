/**
 * Q-1: open every help page in English and in Hebrew and fail on a broken internal link or a
 * missing translation.
 *
 * "Help page" here means every place a reader goes for help:
 * - the written pages in docs/help (their links and pictures must point at something that exists);
 * - the `? Help` dialog of every registered screen, report, settings section and analytical tool,
 *   rendered in Hebrew (it must say the screen's own description in Hebrew, and nothing else in
 *   English except the "English" language button);
 * - the how-to library, rendered in Hebrew (title, summary, steps, limit, category and counts).
 *
 * When this fails, the message names the page and what is missing. Run it alone with
 * `npm run help:check`.
 */
import './helpers/dom';
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ScreenHelpDialog } from '../components/support/ScreenHelpHeader';
import HelpGuideView from '../components/support/HelpGuideView';
import { screenHelpIndex, type ScreenHelpEntry } from '../lib/screenHelpIndex';
import { HOW_TO_ARTICLES, HOW_TO_CATEGORY_HE } from '../lib/helpCenterArticles';
import { BRAND_NAME } from '../config/brand';
import { useUIStore } from '../stores/useUIStore';
import { stubFetch } from './helpers/dom';

const HELP_DIR = path.join('docs', 'help');
const HEBREW = /[\u05d0-\u05ea]/;

afterEach(() => {
  cleanup();
  useUIStore.setState({ language: 'en' });
});

/** GitHub's heading anchor: lower case, punctuation dropped, spaces to hyphens. */
function headingAnchors(markdown: string): Set<string> {
  return new Set(
    [...markdown.matchAll(/^#{1,6}\s+(.+?)\s*#*$/gm)].map(([, heading]) =>
      heading.trim().toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, '').replace(/\s/g, '-'),
    ),
  );
}

/** Every relative `](target)` in a markdown file that does not resolve, as "target: why". */
function brokenLinks(
  file: string,
  markdown: string,
  exists: (file: string) => boolean = (f) => fs.existsSync(f),
  read: (file: string) => string = (f) => fs.readFileSync(f, 'utf8'),
): string[] {
  const problems: string[] = [];
  // fenced code is an example, not a link
  const prose = markdown.replace(/```[\s\S]*?```/g, '');
  for (const [, target] of prose.matchAll(/\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g)) {
    if (/^[a-z][a-z0-9+.-]*:/i.test(target)) continue; // https:, mailto:
    const [filePart, anchor] = target.split('#');
    const resolved = filePart ? path.join(path.dirname(file), decodeURIComponent(filePart)) : file;
    if (!exists(resolved)) {
      problems.push(`${target}: ${resolved} does not exist`);
      continue;
    }
    if (anchor && resolved.endsWith('.md') && !headingAnchors(read(resolved)).has(decodeURIComponent(anchor).toLowerCase())) {
      problems.push(`${target}: no heading "#${anchor}" in ${resolved}`);
    }
  }
  return problems;
}

/** Text a Hebrew reader would see in English: Latin words, ignoring codes such as CSV, PDF or ids. */
function englishTextIn(root: HTMLElement): string[] {
  const allowed = new Set(['English', BRAND_NAME, 'Español']);
  const found: string[] = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = (node.textContent || '').trim();
    if (!text || HEBREW.test(text) || allowed.has(text)) continue;
    // an identifier shown in a monospaced badge (the screen id) is a code, not prose
    if (node.parentElement?.classList.contains('font-mono')) continue;
    // a word of two or more letters that is not an all-capitals abbreviation
    if (/\b(?![A-Z0-9]+\b)[A-Za-z]{2,}\b/.test(text)) found.push(text);
  }
  return found;
}

function tabFor(entry: ScreenHelpEntry): string {
  if (entry.group === 'Report') return 'reports';
  if (entry.group === 'Settings') return 'settings';
  if (entry.group === 'Screen') return entry.id;
  return 'intelligence';
}

test('the link check itself: a missing file or heading is reported, a good link is not', () => {
  const files: Record<string, string> = {
    [path.join('docs', 'help', 'a.md')]: '# Page A\n## Key tasks\n',
    [path.join('public', 'help', 'a.webp')]: '',
  };
  const exists = (file: string) => file in files;
  const read = (file: string) => files[file];
  const page = path.join('docs', 'help', 'b.md');
  assert.deepEqual(
    brokenLinks(page, '[ok](a.md) [ok](a.md#key-tasks) ![p](../../public/help/a.webp) [web](https://example.com) ```\n[example](nowhere.md)\n```', exists, read),
    [],
  );
  assert.deepEqual(brokenLinks(page, '[gone](c.md)', exists, read), [`c.md: ${path.join('docs', 'help', 'c.md')} does not exist`]);
  assert.deepEqual(brokenLinks(page, '[gone](a.md#steps)', exists, read), [`a.md#steps: no heading "#steps" in ${path.join('docs', 'help', 'a.md')}`]);
});

test('every link and picture on every written help page points at something that exists', () => {
  const pages = fs.readdirSync(HELP_DIR).filter((name) => name.endsWith('.md'));
  assert.ok(pages.length >= 20, `expected the help pages in ${HELP_DIR}, found ${pages.length}`);
  let links = 0;
  const problems: string[] = [];
  for (const name of pages) {
    const file = path.join(HELP_DIR, name);
    const markdown = fs.readFileSync(file, 'utf8');
    links += [...markdown.matchAll(/\]\(/g)].length;
    for (const problem of brokenLinks(file, markdown)) problems.push(`${file} → ${problem}`);
  }
  assert.ok(links >= 20, 'the pages link to each other and to their pictures');
  assert.deepEqual(problems, [], `broken help links:\n${problems.join('\n')}`);
});

test('every registered screen has its own Hebrew help: Hebrew, two to four sentences, not the English', () => {
  const sentences = (text: string) => text.split(/[.!?](?:\s|$)/).filter((part) => part.trim()).length;
  const entries = screenHelpIndex();
  assert.ok(entries.length > 200, 'screens, reports, settings and tools are all indexed');
  const problems: string[] = [];
  for (const entry of entries) {
    if (!entry.help.trim()) problems.push(`${entry.key}: no English help`);
    if (!entry.helpHe.trim()) {
      problems.push(`${entry.key}: no Hebrew help — add it to src/config/screenHelpHe.ts`);
      continue;
    }
    if (!HEBREW.test(entry.helpHe)) problems.push(`${entry.key}: the Hebrew help is not Hebrew`);
    const count = sentences(entry.helpHe);
    if (count < 2 || count > 4) problems.push(`${entry.key}: ${count} Hebrew sentences, expected 2–4`);
    if (entry.helpHe === entry.help) problems.push(`${entry.key}: the Hebrew help is the English text`);
    if (!HEBREW.test(entry.labelHe)) problems.push(`${entry.key}: the Hebrew name "${entry.labelHe}" is not Hebrew`);
  }
  assert.deepEqual(problems, [], problems.join('\n'));
});

test('every Help dialog opened in Hebrew shows that screen\'s Hebrew help and no English text', () => {
  const problems: string[] = [];
  for (const entry of screenHelpIndex()) {
    useUIStore.setState({ language: 'he' });
    const { container, unmount } = render(<ScreenHelpDialog entry={entry} activeTab={tabFor(entry)} onClose={() => {}} />);
    if (!container.ownerDocument.body.textContent?.includes(entry.helpHe)) problems.push(`${entry.key}: its Hebrew help is not shown`);
    for (const text of englishTextIn(container.ownerDocument.body)) problems.push(`${entry.key}: English text "${text.slice(0, 80)}"`);
    unmount();
  }
  assert.deepEqual(problems, [], problems.slice(0, 40).join('\n'));
});

test('every Help dialog opened in English shows that screen\'s English help', () => {
  const missing: string[] = [];
  for (const entry of screenHelpIndex()) {
    const { container, unmount } = render(<ScreenHelpDialog entry={entry} activeTab={tabFor(entry)} onClose={() => {}} />);
    if (!container.ownerDocument.body.textContent?.includes(entry.help)) missing.push(entry.key);
    unmount();
  }
  assert.deepEqual(missing, []);
});

test('every how-to article is complete in Hebrew, step for step', () => {
  const problems: string[] = [];
  for (const article of HOW_TO_ARTICLES) {
    if (!HEBREW.test(article.titleHe)) problems.push(`${article.id}: titleHe`);
    if (!HEBREW.test(article.summaryHe)) problems.push(`${article.id}: summaryHe`);
    if (article.stepsHe.length !== article.stepsEn.length) problems.push(`${article.id}: ${article.stepsHe.length} Hebrew steps for ${article.stepsEn.length} English`);
    article.stepsHe.forEach((step, index) => {
      if (!HEBREW.test(step)) problems.push(`${article.id}: Hebrew step ${index + 1}`);
    });
    if (article.limitNoteEn && !HEBREW.test(article.limitNoteHe ?? '')) problems.push(`${article.id}: limitNoteHe`);
    if (!HOW_TO_CATEGORY_HE[article.category]) problems.push(`${article.id}: no Hebrew name for the category "${article.category}"`);
  }
  assert.deepEqual(problems, [], problems.join('\n'));
});

test('the how-to library opens in Hebrew for a Hebrew reader and shows no English text', async () => {
  stubFetch(200, {});
  useUIStore.setState({ language: 'he' });
  render(<HelpGuideView />);
  await act(async () => {
    // G-6: the tab itself is in Hebrew now too
    fireEvent.click(screen.getByRole('button', { name: /^מדריכי הפעלה \(/ }));
  });
  const library = screen.getByRole('region', { name: /מדריכי הפעלה/ });
  assert.equal(library.querySelector('[dir]')?.getAttribute('dir'), 'rtl');
  assert.equal(screen.getByRole('button', { name: 'עברית' }).getAttribute('aria-pressed'), 'true');
  assert.match(library.textContent ?? '', new RegExp(`${HOW_TO_ARTICLES.length} מתוך ${HOW_TO_ARTICLES.length} מדריכים`));
  for (const article of HOW_TO_ARTICLES) assert.ok(library.textContent?.includes(article.titleHe), `${article.id} is listed in Hebrew`);
  assert.deepEqual(englishTextIn(library), []);

  // the picker still switches it for this visit, and English is untouched
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'English' }));
  });
  const english = screen.getByRole('region', { name: /How-To Articles/ });
  assert.match(english.textContent ?? '', new RegExp(`${HOW_TO_ARTICLES.length} of ${HOW_TO_ARTICLES.length} articles`));
  assert.ok(english.textContent?.includes(HOW_TO_ARTICLES[0].titleEn));
});

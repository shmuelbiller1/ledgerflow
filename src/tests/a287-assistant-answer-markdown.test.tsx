/**
 * A-287: the assistant's answers render the model's Markdown cleanly and safely. Real answers from the model
 * tests (`docs/eval/runs/2026-11-26-23-16.json`): a bills table and a bold, bulleted payment question. A table
 * is a real table that scrolls sideways inside the bubble, whose answer takes the keyboard; raw HTML is never rendered; links keep only http and
 * https; a long answer scrolls inside the bubble and can take the keyboard.
 */
import './helpers/dom';
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { cleanup, render, screen, within } from '@testing-library/react';
import { existsSync, readFileSync } from 'node:fs';
import { AssistantMessage } from '../components/intelligence/AssistantMessage';

afterEach(() => cleanup());

type Turn = { case: string; model: string; answer?: string };
/** The run this test was written from is not part of the repository (only some runs are committed), so the
 * Markdown cases run when it is present and are skipped with a named reason when it is not. */
const RUN = 'docs/eval/runs/2026-11-26-23-16.json';
const runAvailable = existsSync(RUN);
const turns = runAvailable ? (JSON.parse(readFileSync(RUN, 'utf8')) as { turns: Turn[] }).turns : [];
const realAnswer = (kase: string, has: string) => {
  const found = turns.find(t => t.case === kase && t.answer?.includes(has))?.answer;
  assert.ok(found, `a real ${kase} answer containing ${has}`);
  return found;
};
const show = (text: string) => render(<AssistantMessage message={{ id: 1, role: 'assistant', text }} />);

test('a real answer with a table: a table with its rows, in a sideways-scrolling area, no pipes left', { skip: runAvailable ? false : `${RUN} is not in this checkout` }, () => {
  const text = realAnswer('due-this-week', '|---|');
  show(text);
  const table = screen.getByRole('table');
  const rows = within(table).getAllByRole('row');
  assert.ok(rows.length >= 3, 'a header and at least two bills');
  assert.ok(within(rows[0]).getByRole('columnheader', { name: 'Amount' }));
  assert.ok(within(table).getByRole('cell', { name: 'USD 310.00' }));
  // the table scrolls sideways by style, and the answer around it takes the keyboard
  const scroller = screen.getByRole('region', { name: 'Answer, scrolls' });
  assert.match(scroller.className, /\[&_table\]:overflow-x-auto/);
  assert.equal(scroller.tabIndex, 0, 'the keyboard can scroll a wide table');
  assert.ok(scroller.contains(table));
  assert.doesNotMatch(screen.getByTestId('answer-body').textContent || '', /\|---/);
});

test('a real answer with bold and a list: strong text and list items, not asterisks', { skip: runAvailable ? false : `${RUN} is not in this checkout` }, () => {
  show(realAnswer('payment', '- **Payment date**'));
  const body = screen.getByTestId('answer-body');
  assert.ok(within(body).getAllByRole('listitem').length >= 2);
  assert.ok(body.querySelector('strong'));
  assert.doesNotMatch(body.textContent || '', /\*\*/);
  assert.equal(body.getAttribute('role'), null, 'a short answer is not a scrolling area');
});

test('raw HTML is shown as nothing, never run; only http and https links, opened safely', () => {
  show([
    'Before <script>window.hacked = true</script><img src=x onerror="window.hacked=true"> after.',
    '',
    '[the rate](https://www.irs.gov/rates) · [bad](javascript:alert(1)) · [data](data:text/html,hi) · [mail](mailto:a@b.c)',
    '',
    '![tracker](https://evil.example/pixel.png)',
  ].join('\n'));
  const body = screen.getByTestId('answer-body');
  assert.equal(body.querySelector('script'), null);
  assert.equal(body.querySelector('img'), null, 'no raw or Markdown images load');
  assert.equal((window as unknown as { hacked?: boolean }).hacked, undefined);
  const links = within(body).getAllByRole('link');
  assert.deepEqual(links.map(a => a.getAttribute('href')), ['https://www.irs.gov/rates']);
  assert.equal(links[0].getAttribute('target'), '_blank');
  assert.match(String(links[0].getAttribute('rel')), /noopener/);
  assert.match(body.textContent || '', /bad · data · mail/, 'a refused link keeps its words, without the link');
  assert.match(body.textContent || '', /tracker/);
});

test('a long answer scrolls inside the bubble and can take the keyboard', () => {
  show(Array.from({ length: 60 }, (_, i) => `- Line ${i + 1}: USD ${i + 1},000.00 for the month`).join('\n'));
  const area = screen.getByRole('region', { name: 'Answer, scrolls' });
  assert.match(area.className, /max-h-\[60vh\]/);
  assert.match(area.className, /overflow-y-auto/);
  assert.equal(area.tabIndex, 0);
});

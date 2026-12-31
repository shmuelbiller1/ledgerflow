/** Tests for the code-scan items that PR #1609 does not change: link safety and page-name parsing. */
import './helpers/dom';
import test from 'node:test';
import assert from 'node:assert/strict';
import { requestedFeaturePhrase } from '../lib/floFeatureNavigation';
import { rememberConnectLink, safeConnectLink, takeConnectLink } from '../lib/pendingConnect';

test('feature navigation asks for the same page as the old expressions on tricky phrasing', () => {
  const oldPhrase = (text: string): string | null => {
    const trimmed = text.trim();
    const match = /^(?:open|show|go to|take me to)\s+(?:the\s+)?(.+?)(?:\s+page)?[.!?]?$/i.exec(trimmed)
      || /^(?:where is|how do i get to)\s+(?:the\s+)?(.+?)[.!?]?$/i.exec(trimmed);
    const requested = match?.[1].trim() ?? '';
    return requested || null;
  };
  const samples = [
    'open sales', 'open the sales', 'open sales page', 'Open Sales Page!', 'open the page.',
    'open a page', 'open a page page', 'open salespage', 'show the Sales.', 'go to reports!!',
    'take me to the chart of accounts', 'where is sales?', 'how do i get to the reports.',
    'where is it!!', 'open the', 'open page', 'open sales.page', 'where is page', 'open   sales  page.',
  ];
  for (const sample of samples) assert.equal(requestedFeaturePhrase(sample)?.phrase ?? null, oldPhrase(sample), sample);
});

test('only this site\'s connect and review links are accepted, with only the known parts', () => {
  const review = `/?${new URLSearchParams({ sandboxId: 'box-e', workspaceId: 'w2', draft: 'dr_1' })}#sandbox-review`;
  assert.equal(safeConnectLink(`/oauth/authorize?client_id=x&state=s1`), '/oauth/authorize?client_id=x&state=s1');
  assert.equal(safeConnectLink(review), review);
  assert.equal(safeConnectLink(`${review}&next=https://elsewhere.example`), null);
  for (const bad of ['https://elsewhere.example/oauth/authorize?x=1', '//elsewhere.example/oauth/authorize?x=1',
    'javascript:alert(1)', '/oauth/authorize', '/invoices', '/?sandboxId=box-e#other', '', null, 42]) {
    assert.equal(safeConnectLink(bad), null, String(bad));
  }
  assert.equal(safeConnectLink('/?sandboxId=%00x#sandbox-review'), '/?sandboxId=x&workspaceId=&draft=#sandbox-review',
    'a control character is removed from a review link instead of being kept in storage');
});

test('a poisoned storage entry is refused and removed, and the kept link drops extra parameters', () => {
  const key = 'lf.pendingConnect';
  sessionStorage.setItem(key, JSON.stringify({ link: 'https://elsewhere.example/x', at: Date.now() }));
  assert.equal(takeConnectLink(), null);
  assert.equal(sessionStorage.getItem(key), null, 'the bad entry is removed');
  sessionStorage.setItem(key, JSON.stringify({ link: '/oauth/authorize?client_id=x', at: Number.NaN }));
  assert.equal(takeConnectLink(), null);
  window.history.replaceState(null, '', '/oauth/authorize?client_id=x&state=s1');
  rememberConnectLink(1_000);
  window.history.replaceState(null, '', '/');
  assert.equal(takeConnectLink(2_000), '/oauth/authorize?client_id=x&state=s1');
  assert.equal(takeConnectLink(2_000), null);
  window.history.replaceState(null, '', '/');
});

test('a connect link with a long text of the app (Gemini) is kept through signing in', () => {
  const link = `/oauth/authorize?${new URLSearchParams({ client_id: 'x', state: 'a+/='.repeat(2_000) })}`;
  assert.equal(safeConnectLink(link), link);
  window.history.replaceState(null, '', link);
  rememberConnectLink(1_000);
  window.history.replaceState(null, '', '/');
  assert.equal(takeConnectLink(2_000), link);
});

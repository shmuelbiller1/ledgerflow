/**
 * FLO-11: "show INV-1042" — Flo's answer carries a link that opens the record. Links come only from what
 * Flo's record tools returned this turn (these books), never from the model's text: found → linked,
 * not found → no link, another workspace's record → never found, so never linked.
 */
import './helpers/dom';
import test, { afterEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'crypto';
import React from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { AssistantMessage } from '../components/intelligence/AssistantMessage';
import { addAnswerLinks, answerLinkHash, MAX_ANSWER_LINKS, recordLinksFromTool, safeAnswerLinks, type AnswerLink } from '../lib/assistantRecordLinks';
import { parseRecordHash } from '../lib/recordLinks';

afterEach(() => cleanup());

describe('links from record tools', () => {
  test('a found invoice becomes a link labelled by its number, opening on Sales', () => {
    const links = recordLinksFromTool('get_record', { collection: 'invoices', record: { id: 'inv_9', number: 'INV-1042', amountCents: 500 } });
    assert.deepEqual(links, [{ type: 'invoice', id: 'inv_9', label: 'INV-1042' }]);
    assert.deepEqual(parseRecordHash(answerLinkHash(links[0])), { tab: 'sales', record: { type: 'invoice', id: 'inv_9' } });
  });

  test('search results link the records that have a screen; others (customers, payments) are not linked', () => {
    const links = recordLinksFromTool('search_records', { matches: [
      { collection: 'customers', id: 'c1', record: { id: 'c1', name: 'Acme' } },
      { collection: 'bills', id: 'b1', record: { id: 'b1', vendorName: 'Landlord' } },
      { collection: 'payments', id: 'p1', record: { id: 'p1' } },
    ] });
    assert.deepEqual(links, [{ type: 'bill', id: 'b1', label: 'Landlord' }]);
  });

  test('nothing found, a refusal, or another tool gives no link', () => {
    assert.deepEqual(recordLinksFromTool('search_records', { matches: [] }), []);
    assert.deepEqual(recordLinksFromTool('get_record', { error: 'not found' }), []);
    assert.deepEqual(recordLinksFromTool('run_report', { collection: 'invoices', record: { id: 'x' } }), []);
  });

  test('at most five, no repeats', () => {
    const all: AnswerLink[] = [];
    const many = Array.from({ length: 8 }, (_, i) => ({ type: 'invoice' as const, id: `i${i % 6}`, label: `INV-${i}` }));
    addAnswerLinks(all, many);
    assert.equal(all.length, MAX_ANSWER_LINKS);
    assert.equal(new Set(all.map(l => l.id)).size, all.length);
  });

  test('the browser drops anything not shaped like a server link', () => {
    assert.deepEqual(safeAnswerLinks([{ type: 'invoice', id: 'a', label: 'INV-1' }, { type: 'javascript', id: 'x', label: 'x' }, { type: 'bill', id: '', label: 'y' }, 'https://evil.example', null]),
      [{ type: 'invoice', id: 'a', label: 'INV-1' }]);
    assert.deepEqual(safeAnswerLinks('not a list'), []);
  });
});

test('the answer shows each link as "Open … in a new tab" pointing at the record', () => {
  render(<AssistantMessage message={{ id: 1, role: 'assistant', text: 'INV-1042 is unpaid.', links: [{ type: 'invoice', id: 'inv_9', label: 'INV-1042' }] }} />);
  const link = screen.getByRole('link', { name: 'Open INV-1042 in a new tab' });
  assert.match(link.getAttribute('href') || '', /#sales\/invoice\/inv_9$/);
  assert.equal(link.getAttribute('target'), '_blank');
});

describe('against the database: another workspace\'s record is never found, so never linked', { skip: !process.env.LF_TEST_DATABASE_URL && 'LF_TEST_DATABASE_URL not set' }, () => {
  test('search in these books links only these books\' invoice', async () => {
    process.env.DATABASE_URL = process.env.LF_TEST_DATABASE_URL;
    const { getDb } = await import('../server/db/firestore');
    const { searchRecords } = await import('../server/services/sandboxTools');
    const db = getDb();
    const mine = `ws_flo11_${crypto.randomBytes(4).toString('hex')}`;
    const theirs = `${mine}_other`;
    try {
      await db.collection('invoices').doc(`${mine}_a`).set({ workspaceId: mine, number: 'INV-1042', status: 'sent' });
      await db.collection('invoices').doc(`${theirs}_a`).set({ workspaceId: theirs, number: 'INV-1042', status: 'sent' });
      const body = await searchRecords(db, mine, { text: 'INV-1042', collections: ['invoices'] }, 'live-assistant');
      assert.deepEqual(recordLinksFromTool('search_records', body).map(l => l.id), [`${mine}_a`]);
      const none = await searchRecords(db, mine, { text: 'INV-9999', collections: ['invoices'] }, 'live-assistant');
      assert.deepEqual(recordLinksFromTool('search_records', none), []);
    } finally {
      await db.pool.query(`delete from public."invoices" where workspace_id = any($1)`, [[mine, theirs]]);
      await db.terminate();
    }
  });
});

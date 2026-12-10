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
import { addAnswerLinks, answerLinkHash, MAX_ANSWER_LINKS, publicAnswerLinks, rankAnswerLinks, recordLinksFromTool, safeAnswerLinks, type AnswerLink } from '../lib/assistantRecordLinks';
import { cachedToolCall } from '../server/services/assistantTurn';
import { parseRecordHash } from '../lib/recordLinks';

afterEach(() => cleanup());

describe('links from record tools', () => {
  test('a found invoice becomes a link labelled by its number, opening on Sales', () => {
    const links = recordLinksFromTool('get_record', { collection: 'invoices', record: { id: 'inv_9', number: 'INV-1042', amountCents: 500 } });
    assert.deepEqual(links, [{ type: 'invoice', id: 'inv_9', label: 'INV-1042', collection: 'invoices' }]);
    assert.deepEqual(parseRecordHash(answerLinkHash(links[0])), { tab: 'sales', record: { type: 'invoice', id: 'inv_9' } });
  });

  test('search results link supported records, including payments', () => {
    const links = recordLinksFromTool('search_records', { matches: [
      { collection: 'customers', id: 'c1', record: { id: 'c1', name: 'Acme' } },
      { collection: 'bills', id: 'b1', record: { id: 'b1', vendorName: 'Landlord' } },
      { collection: 'payments', id: 'p1', record: { id: 'p1' } },
      { collection: 'chartAccounts', id: 'a1', record: { id: 'a1', name: 'Rent' } },
      { collection: 'inventory', id: 'i1', record: { id: 'i1', name: 'Chair' } },
    ] });
    assert.deepEqual(links, [{ type: 'customer', id: 'c1', label: 'Acme', collection: 'customers' }, { type: 'bill', id: 'b1', label: 'Landlord', collection: 'bills' }, { type: 'payment', id: 'p1', label: 'p1', collection: 'payments' }, { type: 'account', id: 'a1', label: 'Rent', collection: 'chartAccounts' }, { type: 'item', id: 'i1', label: 'Chair', collection: 'inventory' }]);
    assert.deepEqual(publicAnswerLinks(links), [{ type: 'customer', id: 'c1', label: 'Acme' }, { type: 'bill', id: 'b1', label: 'Landlord' }, { type: 'payment', id: 'p1', label: 'p1' }, { type: 'account', id: 'a1', label: 'Rent' }, { type: 'item', id: 'i1', label: 'Chair' }], 'the reply carries no collection or version');
  });

  test('accounts, items, projects and recurring schedules have safe links to their own screens', () => {
    for (const [collection, type, tab] of [['chartAccounts', 'account', 'ledger'], ['inventory', 'item', 'inventory'], ['recurring', 'recurring', 'recurring'], ['projects', 'project', 'projects']] as const) {
      const [found] = recordLinksFromTool('get_record', { collection, record: { id: 'record /1', name: 'Example' } });
      assert.deepEqual(parseRecordHash(answerLinkHash(found)), { tab, record: { type, id: 'record /1' } });
      assert.deepEqual(safeAnswerLinks([{ type, id: 'new', label: 'invalid' }]), []);
      assert.deepEqual(recordLinksFromTool('list_records', { collection, records: [{ id: 'new' }] }), []);
    }
  });

  test('scoped list pages link only supported returned records and never the reserved creation ID', () => {
    assert.deepEqual(recordLinksFromTool('list_records', { collection: 'invoices', records: [
      { id: 'inv_1', number: 'INV-1' }, { id: 'new', number: 'Do not create' }, { number: 'No id' }, { id: 'inv_2', number: 'INV-2' }, null,
    ], nextCursor: 'other-page' }), [
      { type: 'invoice', id: 'inv_1', label: 'INV-1', collection: 'invoices' },
      { type: 'invoice', id: 'inv_2', label: 'INV-2', collection: 'invoices' },
    ]);
    assert.deepEqual(recordLinksFromTool('list_records', { collection: 'payments', records: [{ id: 'p1' }] }), [{ type: 'payment', id: 'p1', label: 'p1', collection: 'payments' }]);
    assert.deepEqual(recordLinksFromTool('list_records', { collection: 'invoices', records: 'invalid' }), []);
  });

  test('customer and vendor links point to their pages; reserved new IDs never become creation links', () => {
    for (const [collection, type, tab] of [['customers', 'customer', 'sales'], ['vendors', 'vendor', 'purchases']] as const) {
      const [found] = recordLinksFromTool('get_record', { collection, record: { id: 'party 1', name: 'Acme' } });
      assert.deepEqual(parseRecordHash(answerLinkHash(found)), { tab, record: { type, id: 'party 1' } });
      assert.deepEqual(recordLinksFromTool('get_record', { collection, record: { id: 'new', name: 'Acme' } }), []);
      assert.deepEqual(safeAnswerLinks([{ type, id: 'new', label: 'Acme' }]), []);
    }
    assert.deepEqual(recordLinksFromTool('get_record', { collection: 'invoices', record: { id: 'new' } }), []);
  });

  test('a repeated lookup answered from the cache still gives its link', async () => {
    const seen: string[] = [];
    const stored = new Map<string, unknown>();
    const cache = { read: async (name: string, args: Record<string, unknown>, load: () => Promise<{ value: unknown; cache: boolean }>) => {
      const key = name + JSON.stringify(args);
      if (stored.has(key)) return { value: stored.get(key), hit: true };
      const { value } = await load(); stored.set(key, value); return { value, hit: false };
    } };
    let calls = 0;
    const input = { callTool: async () => { calls++; return { collection: 'invoices', record: { id: 'inv_9', number: 'INV-1042' } }; },
      cache: cache as never, onToolResult: (name: string, value: unknown) => { seen.push(...recordLinksFromTool(name, value).map(l => l.id)); } };
    const first = await cachedToolCall(input, 'get_record', { id: 'inv_9' });
    const second = await cachedToolCall(input, 'get_record', { id: 'inv_9' });
    assert.deepEqual([first.hit, second.hit, calls], [false, true, 1]);
    assert.deepEqual(seen, ['inv_9', 'inv_9'], 'the cache hit reports its result too');
  });

  test('nothing found, a refusal, or another tool gives no link', () => {
    assert.deepEqual(recordLinksFromTool('search_records', { matches: [] }), []);
    assert.deepEqual(recordLinksFromTool('get_record', { error: 'not found' }), []);
    assert.deepEqual(recordLinksFromTool('run_report', { collection: 'invoices', record: { id: 'x' } }), []);
  });

  test('the record the question names comes first, before the cap', () => {
    const found = ['INV-10', 'INV-11', 'INV-12', 'INV-13', 'INV-14', 'INV-1'].map(n => ({ type: 'invoice' as const, id: n, label: n }));
    const ranked = rankAnswerLinks(found, 'Show invoice INV-1');
    assert.equal(ranked.length, MAX_ANSWER_LINKS);
    assert.equal(ranked[0].label, 'INV-1', 'INV-1 is linked even though five others were found first');
    assert.equal(rankAnswerLinks([{ type: 'bill' as const, id: 'b', label: 'March rent' }, { type: 'bill' as const, id: 'a', label: 'Phone' }], 'open the march rent bill')[0].id, 'b');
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

      // The added party links still come exclusively from the tool's workspace-scoped reads.
      for (const collection of ['customers', 'vendors']) {
        await db.collection(collection).doc(`${mine}_${collection}`).set({ workspaceId: mine, name: 'Acme Record' });
        await db.collection(collection).doc(`${theirs}_${collection}`).set({ workspaceId: theirs, name: 'Acme Record' });
        const parties = await searchRecords(db, mine, { text: 'Acme Record', collections: [collection] }, 'live-assistant');
        assert.deepEqual(recordLinksFromTool('search_records', parties).map(l => l.id), [`${mine}_${collection}`]);
      }

      for (const collection of ['chartAccounts', 'inventory', 'recurring', 'projects']) {
        await db.collection(collection).doc(`${mine}_${collection}`).set({ workspaceId: mine, name: 'Shared example' });
        await db.collection(collection).doc(`${theirs}_${collection}`).set({ workspaceId: theirs, name: 'Shared example' });
        const { getRecord, listRecords } = await import('../server/services/sandboxTools');
        const own = await getRecord(db, mine, { collection, id: `${mine}_${collection}` }, 'live-assistant');
        assert.deepEqual(recordLinksFromTool('get_record', own).map(l => l.id), [`${mine}_${collection}`]);
        await assert.rejects(() => getRecord(db, mine, { collection, id: `${theirs}_${collection}` }, 'live-assistant'), /No such record/);
        const list = await listRecords(db, mine, { collection, limit: 50 }, 'live-assistant');
        assert.deepEqual(recordLinksFromTool('list_records', list).map(l => l.id), [`${mine}_${collection}`]);
        const { sameInLiveBooks } = await import('../server/services/assistantTurnHandler');
        const id = `${mine}_${collection}`;
        const data = (await db.collection(collection).doc(id).get()).data();
        const draft = (value: unknown) => ({ collection: () => ({ doc: () => ({ get: async () => ({ data: () => value }) }) }) }) as never;
        const found = recordLinksFromTool('get_record', own);
        assert.equal((await sameInLiveBooks(db, draft(data), mine, found)).length, 1);
        assert.deepEqual(await sameInLiveBooks(db, draft({ ...data, name: 'Draft only change' }), mine, found), []);
        assert.deepEqual(await sameInLiveBooks(db, draft(undefined), mine, found), []);
      }

      // the real live-assistant projection (no updatedAt reaches the tool result) still links an unchanged record
      const { getRecord, listRecords } = await import('../server/services/sandboxTools');
      await db.collection('invoices').doc(`${mine}_b`).set({ workspaceId: mine, number: 'INV-7', updatedAt: '2026-12-01T00:00:00Z' });
      const read = await getRecord(db, mine, { collection: 'invoices', id: `${mine}_b` }, 'live-assistant');
      const list = await listRecords(db, mine, { collection: 'invoices', limit: 50 }, 'live-assistant');
      const listLinks = recordLinksFromTool('list_records', list);
      assert.ok(listLinks.some(link => link.id === `${mine}_b`));
      assert.ok(listLinks.every(link => !link.id.startsWith(theirs)), 'another workspace cannot enter a list page');
      const projected = await listRecords(db, mine, { collection: 'invoices', limit: 50, fields: ['number'] }, 'live-assistant');
      const projectedLinks = recordLinksFromTool('list_records', projected);
      assert.ok(projectedLinks.every(link => !link.id.startsWith(theirs)));
      const found = recordLinksFromTool('get_record', read);
      assert.deepEqual(found.map(l => l.label), ['INV-7']);

      // a draft chat: kept only when the draft's books and the live books hold the same contents
      const { sameInLiveBooks } = await import('../server/services/assistantTurnHandler');
      const liveData = (await db.collection('invoices').doc(`${mine}_b`).get()).data();
      const draftBooks = (byId: Record<string, unknown>) => ({ collection: () => ({ doc: (id: string) => ({ get: async () => ({ data: () => byId[id] }) }) }) }) as never;
      const unchanged = await sameInLiveBooks(db, draftBooks({ [`${mine}_b`]: liveData }), mine, found);
      assert.deepEqual(unchanged.map(l => l.label), ['INV-7'], 'an unchanged live record keeps its link');
      const edited = await sameInLiveBooks(db, draftBooks({ [`${mine}_b`]: { ...liveData, status: 'void' } }), mine, found);
      assert.deepEqual(edited, [], 'edited in the draft: not linked');
      const draftOnly = await sameInLiveBooks(db, draftBooks({ x: { workspaceId: mine } }), mine, [{ type: 'invoice', id: 'x', label: 'INV-8', collection: 'invoices' }]);
      assert.deepEqual(draftOnly, [], 'only in the draft: not linked');
      const theirsLink = await sameInLiveBooks(db, draftBooks({}), mine, [{ type: 'invoice', id: `${theirs}_a`, label: 'INV-1042', collection: 'invoices' }]);
      assert.deepEqual(theirsLink, [], 'another workspace: not linked');
    } finally {
      await db.pool.query(`delete from public."invoices" where workspace_id = any($1)`, [[mine, theirs]]);
      await db.pool.query(`delete from public."customers" where workspace_id = any($1)`, [[mine, theirs]]);
      await db.pool.query(`delete from public."vendors" where workspace_id = any($1)`, [[mine, theirs]]);
      for (const table of ['chartAccounts', 'inventory', 'recurring', 'projects']) await db.pool.query(`delete from public."${table}" where workspace_id = any($1)`, [[mine, theirs]]);
      await db.terminate();
    }
  });
});


test('day plan links only scoped returned invoice and bill items, not bank lines or model text', () => {
  const links = recordLinksFromTool('plan_my_day', {
    overdueInvoices: { count: 50, oldest: [{ id: 'inv1', number: 'INV-7' }, { id: 'new', number: 'reserved' }] },
    draftInvoices: { items: [{ id: 'inv2', number: 'INV-8' }] },
    billsDueSoon: { next: [{ id: 'bill1', number: 'BILL-9' }] },
    unmatchedBankLines: { items: [{ id: 'bank1', name: 'private bank line' }] },
    arbitrary: { items: [{ id: 'inv3', number: 'made up' }] },
  });
  assert.deepEqual(links.map(({ type, id, label }) => ({ type, id, label })), [
    { type: 'invoice', id: 'inv1', label: 'INV-7' },
    { type: 'invoice', id: 'inv2', label: 'INV-8' },
    { type: 'bill', id: 'bill1', label: 'BILL-9' },
  ]);
  assert.deepEqual(recordLinksFromTool('plan_my_day', { overdueInvoices: 'invalid', billsDueSoon: { next: null } }), []);
});


test('day plan draft links still require identical live documents', async () => {
  const { sameInLiveBooks } = await import('../server/services/assistantTurnHandler');
  const links = recordLinksFromTool('plan_my_day', { overdueInvoices: { oldest: [{ id: 'a', number: 'INV-A' }, { id: 'b', number: 'INV-B' }] } });
  const live = { a: { workspaceId: 'w', amountCents: 10 }, b: { workspaceId: 'w', amountCents: 20 } };
  const draft = { a: live.a, b: { ...live.b, amountCents: 30 } };
  const db = (rows: Record<string, unknown>) => ({ collection: () => ({ doc: (id: string) => ({ get: async () => ({ data: () => rows[id] }) }) }) }) as never;
  assert.deepEqual((await sameInLiveBooks(db(live), db(draft), 'w', links)).map(link => link.id), ['a']);
  assert.deepEqual(await sameInLiveBooks(db(live), db(draft), 'other', links), []);
});

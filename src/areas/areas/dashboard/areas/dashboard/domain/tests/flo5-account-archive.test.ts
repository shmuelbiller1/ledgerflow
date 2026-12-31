/**
 * FLO-5 end to end: export the whole account archive → the original account is deleted (its workspace stays
 * in the 30-day recovery window, so every old id is still taken) → a NEW account creates a workspace →
 * imports the archive → the same reports, records, attachment (its bytes), settings and Flo memory.
 * An edited archive, or importing into a workspace the person does not own, is refused.
 *
 * Figures, worked by hand (USD, cents in the code):
 *   E1 owner's capital  Dr Bank 1,000.00 / Cr Capital 1,000.00
 *   E2 invoice INV-1    Dr Receivables 330.00 / Cr Sales 300.00, Cr Tax payable 30.00
 *   E3 payment of INV-1 Dr Bank 330.00 / Cr Receivables 330.00
 * Trial balance: Bank 1,330.00 Dr · Capital 1,000.00 Cr · Sales 300.00 Cr · Tax payable 30.00 Cr; totals 1,660.00.
 * Profit and loss: income 300.00, expenses 0, net income 300.00.
 */
import test, { after, before, describe } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'crypto';
import type { Firestore } from '../server/db/pgFirestore';
import { ARCHIVE_KIND, exportAccountArchive, importAccountArchive, NOT_IN_ARCHIVE, remapBackupIds, signArchive } from '../server/services/accountArchiveService';
import { forgetPerson, forgetWorkspace, listChats, readKeepChats, readMemorySettings, readMessages, saveChatTurn, saveKeepChats, saveMemorySettings } from '../server/services/conversationStore';
import { computeProfitAndLoss, computeTrialBalance } from '../server/reports/computeReports';
import { WORKSPACE_PURGE_ORDER } from '../constants/collections';
import type { ChartAccount, Transaction } from '../types';

const url = process.env.LF_TEST_DATABASE_URL;

describe('FLO-5 account archive: export → delete → new account → import (database)', { skip: !url && 'LF_TEST_DATABASE_URL not set' }, () => {
  const s = crypto.randomBytes(4).toString('hex');
  const OLD = `old-${s}`, NEW = `new-${s}`, STRANGER = `stranger-${s}`;
  const wsOld = `ws_flo5_old_${s}`, wsNew = `ws_flo5_new_${s}`, wsOther = `ws_flo5_other_${s}`;
  const id = (n: string) => `${wsOld}_${n}`;
  const FILE_URL = 'data:application/pdf;base64,JVBERi0xLjQK';
  let db: Firestore;

  const rows = async (ws: string, coll: string) => (await db.collection(coll).where('workspaceId', '==', ws).get()).docs.map(d => ({ ...d.data(), id: d.id }));
  const reports = async (ws: string) => {
    const accounts = await rows(ws, 'chartAccounts') as unknown as ChartAccount[];
    const entries = await rows(ws, 'transactions') as unknown as Transaction[];
    const tb = computeTrialBalance(accounts, entries, '2026-03-31', undefined, 'USD');
    const name = new Map(accounts.map(a => [a.id, a.name]));
    return {
      tb: Object.fromEntries(tb.accounts.map(a => [name.get(a.id), a.netSigned])),
      totals: [tb.totalDebit, tb.totalCredit],
      pl: (({ income, expense, netIncome }) => [income.total, expense.total, netIncome])(computeProfitAndLoss(accounts, entries, '2026-03-01', '2026-03-31', 'USD')),
    };
  };

  before(async () => {
    process.env.DATABASE_URL = url;
    const { getDb } = await import('../server/db/firestore');
    db = getDb() as unknown as Firestore;
    await db.collection('workspaces').doc(wsOld).set({ uid: OLD, name: 'Old books', plan: 'starter', currency: 'USD', settings: { invoicePrefix: 'INV-' }, stripeConnectAccountId: 'acct_old_business' });
    await db.collection('vendors').doc('v7').set({ workspaceId: wsOld, name: 'Short-id vendor', code: 'v7' });
    await db.collection('dimensionNodes').doc(`${wsOld}_location_L1`).set({ workspaceId: wsOld, id: 'L1', dimensionId: 'location', name: 'Warehouse' });
    await db.collection('chartAccounts').doc('1100').set({ workspaceId: wsOld, name: 'Short AR', code: '1100x', type: 'asset' });
    await db.collection('workspaces').doc(wsOld).set({ defaultAccountMappings: { ar: '1100' } }, { merge: true });
    await db.collection('documents').doc(`${wsOld}_stage_invoice_${id('inv1')}`).set({ workspaceId: wsOld, kind: 'stage', record: { id: id('inv1'), collection: 'invoices' }, stage: 'Sent' });
    for (const [n, type, code] of [['Bank', 'asset', '1000'], ['Receivables', 'asset', '1100'], ['Tax payable', 'liability', '2200'], ['Capital', 'equity', '3000'], ['Sales', 'income', '4000']]) {
      await db.collection('chartAccounts').doc(id(n.replace(' ', ''))).set({ workspaceId: wsOld, name: n, code, type });
    }
    const entry = (n: string, lines: [string, number][]) => db.collection('transactions').doc(id(n)).set({
      workspaceId: wsOld, date: '2026-03-10', description: n, status: 'completed', type: 'actual',
      totalAmountCents: lines.reduce((sum, [, c]) => sum + Math.max(0, c), 0),
      lines: lines.map(([a, amountCents]) => ({ accountId: id(a), amountCents })),
    });
    await entry('e1', [['Bank', 100000], ['Capital', -100000]]);
    await entry('e2', [['Receivables', 33000], ['Sales', -30000], ['Taxpayable', -3000]]);
    await entry('e3', [['Bank', 33000], ['Receivables', -33000]]);
    await db.collection('customers').doc(id('c1')).set({ workspaceId: wsOld, name: 'Acme', portalToken: 'portal-secret-old' });
    await db.collection('periods').doc(`${wsOld}_2026-03`).set({ workspaceId: wsOld, periodId: '2026-03', status: 'open' });
    await db.collection('invoices').doc(id('inv1')).set({
      workspaceId: wsOld, number: 'INV-1', customerId: id('c1'), status: 'paid', date: '2026-03-10', taxRate: 10,
      items: [{ description: 'Widget', quantity: 2, unitPriceCents: 15000 }], taxAmountCents: 3000, amountCents: 33000, amountPaidCents: 33000,
      paymentToken: 'pay-link-old',
    });
    await db.collection('payments').doc(id('p1')).set({ workspaceId: wsOld, invoiceId: id('inv1'), amountCents: 33000, date: '2026-03-10' });
    await db.collection('documents').doc(id('att')).set({
      workspaceId: wsOld, uid: OLD, name: 'contract.pdf', fileUrl: FILE_URL, mimeType: 'application/pdf', sizeBytes: 9,
      linkedCollection: 'invoices', linkedId: id('inv1'), linkedLabel: 'Invoice INV-1',
    });
    await db.collection('customTemplates').doc(`tpl_${s}`).set({ uid: OLD, name: 'My blue invoice', layout: 'blue' });
    await saveMemorySettings(db.pool, wsOld, OLD, { enabled: true, compressAfterDays: 7, budgetTokens: 8000 });
    await saveChatTurn(db.pool, wsOld, OLD, { chatId: 'older', createChat: true, title: 'Older chat', messages: [{ role: 'user', content: 'INV-1 is $330' }, { role: 'assistant', content: 'Yes, paid in full.' }] });
    await saveKeepChats(db.pool, wsOld, OLD, false);
    // the new account's empty workspace, and one it does not own
    // the new workspace already has its books closed through February (an archive must still import: Codex #1072)
    await db.collection('workspaces').doc(wsNew).set({ uid: NEW, name: 'New books', plan: 'starter', currency: 'USD', lockDate: '2026-02-28' });
    await db.collection('workspaces').doc(wsOld).set({ lockDate: '2026-02-28' }, { merge: true });
    await db.collection('workspaces').doc(wsOther).set({ uid: STRANGER, name: 'Not yours', plan: 'starter', currency: 'USD' });
  });

  after(async () => {
    for (const ws of [wsOld, wsNew, wsOther]) {
      for (const table of [...WORKSPACE_PURGE_ORDER, 'workspaces']) await db.pool.query(`delete from public."${table}" where workspace_id = $1 or id = $1`, [ws]);
      await forgetWorkspace(db.pool, ws);
    }
    await db.pool.query(`delete from public."customTemplates" where data->>'uid' = any($1)`, [[OLD, NEW]]);
    await db.pool.query(`delete from public."periods" where id = any($1)`, [[`${wsOld}_2026-03`, `${wsNew}_2026-03`]]);
    await db.pool.query(`delete from public."vendors" where id = 'v7'`);
    await db.pool.query(`delete from public."chartAccounts" where id = '1100'`);
    await db.pool.query(`delete from public."dimensionNodes" where id like $1 or id like $2`, [`${wsOld}%`, `${wsNew}%`]);
  });

  test('ids are remapped everywhere, including references and the workspace', () => {
    const { backup, ids } = remapBackupIds({ workspace: { id: 'w1' }, invoices: [{ id: 'inv_aaaa', customerId: 'cus_bbbb', workspaceId: 'w1' }], customers: [{ id: 'cus_bbbb' }] }, 'w2');
    const [inv] = backup.invoices as Array<Record<string, unknown>>;
    assert.equal(inv.id, ids.get('inv_aaaa'));
    assert.equal(inv.customerId, ids.get('cus_bbbb'));
    assert.equal(inv.workspaceId, 'w2');
    assert.equal((backup.workspace as { id: string }).id, 'w2');
    // a long id that is also an account's code keeps the code (Codex #1072)
    const coded = remapBackupIds({ workspace: { id: 'w1' }, accounts: [{ id: '11000000', code: '11000000', name: 'AR' }] }, 'w2').backup;
    const [acct] = coded.accounts as Array<Record<string, unknown>>;
    assert.notEqual(acct.id, '11000000');
    assert.equal(acct.code, '11000000');
    // entries and rules name their project without an Id suffix; a plain project label stays (Codex #1072)
    const proj = remapBackupIds({ workspace: { id: 'w1' }, projects: [{ id: 'prj_aaaa' }],
      journalEntries: [{ id: 'je_1', lines: [{ project: 'prj_aaaa' }, { project: 'Kitchen' }] }],
      automationRules: [{ id: 'r_1', targetProject: 'prj_aaaa' }] }, 'w2');
    const newProject = proj.ids.get('prj_aaaa');
    const [je] = proj.backup.journalEntries as Array<{ lines: Array<{ project: string }> }>;
    assert.deepEqual(je.lines.map(l => l.project), [newProject, 'Kitchen']);
    assert.equal((proj.backup.automationRules as Array<{ targetProject: string }>)[0].targetProject, newProject);
    // a name that reads the same as the old workspace id keeps its text (CodeRabbit #1072)
    const named = remapBackupIds({ workspace: { id: 'ws_old', name: 'ws_old' }, invoices: [{ id: 'inv_1', workspaceId: 'ws_old', memo: 'ws_old' }] }, 'ws_new').backup;
    assert.equal((named.workspace as { name: string }).name, 'ws_old');
    const [namedInvoice] = named.invoices as Array<{ workspaceId: string; memo: string }>;
    assert.deepEqual([namedInvoice.workspaceId, namedInvoice.memo], ['ws_new', 'ws_old']);
    // entry links, posted stock-cost corrections and recurring schedules follow the import (Codex #1072)
    const more = remapBackupIds({ workspace: { id: 'w1', uid: 'old-person' },
      transactions: [{ id: 'tx_aaaa' }, { id: 'tx_bbbb' }, { id: 'tx_corr', metadata: { repostKey: 'inv_item', correctsTxId: 'tx_aaaa' } }],
      inventory: [{ id: 'inv_item' }],
      documentRecords: [{ id: 'lnk_1', kind: 'entryLink', a: 'tx_aaaa', b: 'tx_bbbb', note: 'tx_aaaa' }],
      recurring: [{ id: 'rec_1', uid: 'old-person' }, { id: 'rec_2', uid: 'a-teammate' }] }, 'w2', 'new-person');
    const m = more.ids;
    const [link] = more.backup.documentRecords as Array<Record<string, string>>;
    assert.deepEqual([link.a, link.b, link.note], [m.get('tx_aaaa'), m.get('tx_bbbb'), 'tx_aaaa']);
    const corr = (more.backup.transactions as Array<{ id: string; metadata?: Record<string, string> }>).find(t => t.metadata)!;
    assert.deepEqual([corr.metadata!.repostKey, corr.metadata!.correctsTxId], [m.get('inv_item'), m.get('tx_aaaa')]);
    assert.deepEqual((more.backup.recurring as Array<{ uid: string }>).map(r => r.uid), ['new-person', 'a-teammate']);
  });

  test('export → delete the account → sign up again → import: everything comes back', async () => {
    const before = await reports(wsOld);
    assert.deepEqual(before.totals, [166000, 166000]);
    assert.deepEqual(before.pl, [30000, 0, 30000]);

    const archive = JSON.parse(JSON.stringify(await exportAccountArchive(db, db.pool, OLD)));
    assert.equal(archive.kind, ARCHIVE_KIND);
    assert.equal(archive.workspaces.length, 1);
    assert.equal(archive.workspaces[0].files[id('att')], FILE_URL, 'the file itself is in the archive');
    assert.equal(archive.workspaces[0].floMemory.keepChats, false, 'the keeping switch is in the archive');
    assert.ok(archive.notInArchive.banks && archive.notInArchive.members && archive.notInArchive.signIn, 'what is not restored is named');

    // the account is deleted: its workspace waits out the 30-day window (old ids stay taken), memory and templates go
    await db.collection('workspaces').doc(wsOld).set({ status: 'pending_deletion' }, { merge: true });
    await forgetPerson(db.pool, OLD);
    await db.pool.query(`delete from public."customTemplates" where data->>'uid' = $1`, [OLD]);

    // a tampered archive and someone else's workspace are refused, and nothing is written
    const tampered = JSON.parse(JSON.stringify(archive));
    tampered.workspaces[0].backup.invoices[0].amountCents = 1;
    await assert.rejects(importAccountArchive(db, db.pool, { uid: NEW }, tampered, { [wsOld]: wsNew }), /not an unchanged archive/);
    await assert.rejects(importAccountArchive(db, db.pool, { uid: NEW }, archive, { [wsOld]: wsOther }), /do not own/);
    assert.equal((await rows(wsNew, 'transactions')).length, 0);

    // only the chosen workspace and the templates are sent, as the screen does
    const part = { kind: archive.kind, schemaVersion: archive.schemaVersion, workspaces: archive.workspaces, templates: archive.templates, templatesSignature: archive.templatesSignature };
    const result = await importAccountArchive(db, db.pool, { uid: NEW }, part, { [wsOld]: wsNew });
    assert.equal(result.workspaces[0].files, 1);
    assert.equal(result.workspaces[0].floMessages, 2);
    assert.equal(result.templates, 1);
    assert.equal(await readKeepChats(db.pool, wsNew, NEW), false, 'keeping off comes back with the archive');
    assert.deepEqual(result.notRestored, NOT_IN_ARCHIVE);

    // the same books
    assert.deepEqual(await reports(wsNew), before);
    for (const coll of ['chartAccounts', 'transactions', 'customers', 'invoices', 'payments']) {
      assert.equal((await rows(wsNew, coll)).length, (await rows(wsOld, coll)).length, coll);
    }
    // references point at the new records, not the old ones
    const [invoice] = await rows(wsNew, 'invoices') as Array<Record<string, unknown>>;
    const [customer] = await rows(wsNew, 'customers');
    assert.equal(invoice.customerId, customer.id);
    assert.notEqual(invoice.id, id('inv1'));
    const [payment] = await rows(wsNew, 'payments') as Array<Record<string, unknown>>;
    assert.equal(payment.invoiceId, invoice.id);
    // the attachment, with its bytes, on the new invoice
    const files = (await rows(wsNew, 'documents') as Array<Record<string, unknown>>).filter(d => d.fileUrl);
    assert.equal(files.length, 1);
    assert.equal(files[0].fileUrl, FILE_URL);
    assert.equal(files[0].linkedId, invoice.id);
    // settings, Flo memory and the personal template
    assert.deepEqual(((await db.collection('workspaces').doc(wsNew).get()).data() || {}).settings, { invoicePrefix: 'INV-' });
    assert.equal(((await db.collection('workspaces').doc(wsNew).get()).data() || {}).uid, NEW, 'the importer owns it');
    assert.deepEqual(await readMemorySettings(db.pool, wsNew, NEW), { enabled: true, compressAfterDays: 7, budgetTokens: 8000 });
    assert.deepEqual((await readMessages(db.pool, wsNew, NEW)).map(m => m.content), ['INV-1 is $330', 'Yes, paid in full.']);
    // each message keeps its original date (Codex #1072)
    assert.deepEqual((await readMessages(db.pool, wsNew, NEW)).map(m => m.createdAt), archive.workspaces[0].floMemory.messages.map((m: { createdAt: string }) => m.createdAt));
    // old chats come back with their metadata, names and dates, and are replaced on a second import
    const savedChats = await listChats(db.pool, wsNew, NEW);
    assert.equal(savedChats.length, 1);
    assert.equal(savedChats[0].id, 'older');
    assert.equal(savedChats[0].title, 'Older chat');
    const templates = (await db.collection('customTemplates').where('uid', '==', NEW).get()).docs.map(d => d.data().name);
    assert.deepEqual(templates, ['My blue invoice']);
    // public links are not copied, so the old invoice can never answer the new one's link (Codex #1072)
    assert.equal(invoice.paymentToken, undefined);
    assert.equal((customer as Record<string, unknown>).portalToken, undefined);
    // a month's period keeps its "<workspace>_<month>" id in the new workspace (Codex #1072)
    assert.ok((await db.collection('periods').doc(`${wsNew}_2026-03`).get()).exists);
    // importing again (the same or another workspace) does not copy the templates a second time (Codex #1072)
    await importAccountArchive(db, db.pool, { uid: NEW }, part, { [wsOld]: wsNew });
    assert.equal((await db.collection('customTemplates').where('uid', '==', NEW).get()).docs.length, 1);
    assert.equal((await readMessages(db.pool, wsNew, NEW)).length, 2, 'Flo memory is replaced, not doubled');
    assert.equal((await listChats(db.pool, wsNew, NEW)).length, 1, 'Flo chats are replaced, not doubled');
    // a second import replaces the stored files instead of leaving duplicates (Codex #1072)
    assert.equal((await rows(wsNew, 'documents') as Array<Record<string, unknown>>).filter(d => d.fileUrl).length, 1);
    // the old business's Stripe payout account is not carried (Codex #1072)
    assert.equal(((await db.collection('workspaces').doc(wsNew).get()).data() || {}).stripeConnectAccountId, undefined);
    // a short record id is remapped, but a field that is not an id keeps its text (Codex #1072)
    const [vendor] = await rows(wsNew, 'vendors') as Array<Record<string, unknown>>;
    assert.notEqual(vendor.id, 'v7');
    assert.equal(vendor.code, 'v7');
    // a dimension node keeps its code and is stored under the new workspace's row key (Codex #1072)
    const node = (await db.collection('dimensionNodes').doc(`${wsNew}_location_L1`).get()).data() || {};
    assert.equal(node.id, 'L1');
    assert.equal(node.name, 'Warehouse');
    // a settings map of ids points at the new account (Codex #1072)
    const newAr = (await rows(wsNew, 'chartAccounts') as Array<Record<string, unknown>>).find(a => a.name === 'Short AR')!;
    assert.equal((((await db.collection('workspaces').doc(wsNew).get()).data() || {}).defaultAccountMappings as Record<string, string>).ar, newAr.id);
    // a stage record's id is rebuilt from the new invoice id (Codex #1072)
    const [currentInvoice] = await rows(wsNew, 'invoices');
    assert.ok((await db.collection('documents').doc(`${wsNew}_stage_invoice_${currentInvoice.id}`).get()).exists);
    // an old archive without the keeping switch means keeping is on
    const oldWs = { ...part.workspaces[0], floMemory: { ...part.workspaces[0].floMemory } };
    delete (oldWs.floMemory as { keepChats?: boolean }).keepChats;
    const { signature: _signature, ...oldBody } = oldWs;
    oldWs.signature = signArchive(oldBody);
    await importAccountArchive(db, db.pool, { uid: NEW }, { ...part, workspaces: [oldWs] }, { [wsOld]: wsNew });
    assert.equal(await readKeepChats(db.pool, wsNew, NEW), true, 'an old archive without the switch turns keeping on');
    // a changed template list is refused before anything is written (Codex #1072)
    await assert.rejects(importAccountArchive(db, db.pool, { uid: NEW }, { ...part, templates: [{ id: 'x', name: 'forged' }] }, { [wsOld]: wsNew }), /templates in this archive were changed/);
  });
});

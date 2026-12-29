import test from 'node:test';
import assert from 'node:assert/strict';
import type { Firestore } from '../server/db/firestore';
import { findLiveVendorLink, mintVendorLink, VENDOR_LINKS, VENDOR_UPLOADS } from '../server/services/vendorPortalService';
import { receiveVendorUpload, VendorUploadError } from '../server/services/vendorUploadService';
import { documentRemoveCommand, documentSaveCommand } from '../server/commands/attachments';
import { runRegisteredCommand } from '../server/utils/commandExecutor';
import { fakeRequest, MemoryDb, owner, runnerDependencies, seedWorkspace } from './helpers/commandTestUtils';

const VALID_PDF = `data:application/pdf;base64,${Buffer.from(
  '%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n',
  'latin1',
).toString('base64')}`;

test('vendor upload links stop working when the workspace is frozen, pending deletion, moved, or missing', async () => {
  const now = new Date('2026-12-20T12:00:00Z');
  const states: Array<[string, Record<string, unknown> | null]> = [
    ['frozen', { concurrentUserLimit: 0 }],
    ['pending_deletion', { status: 'pending_deletion', deletedAt: '2026-12-19T00:00:00Z' }],
    ['moved', { movedTo: { workspaceId: 'ws_new', currency: 'EUR', date: '2026-12-19' } }],
    ['missing', null],
  ];

  for (const [label, extra] of states) {
    const db = new MemoryDb();
    const ws = `ws_vlink_${label}`;
    if (extra !== null) seedWorkspace(db, ws, { currency: 'USD', ...extra });
    db.seed(`vendors/${ws}_v`, { id: `${ws}_v`, workspaceId: ws, name: 'Paper Co' });
    const minted = mintVendorLink({ workspaceId: ws, vendorId: `${ws}_v`, createdBy: owner.uid, days: 30, now });
    db.seed(`${VENDOR_LINKS}/${minted.link.id}`, minted.link as unknown as Record<string, unknown>);

    assert.equal(
      await findLiveVendorLink(db as unknown as Firestore, minted.token, now),
      null,
      `findLiveVendorLink must reject ${label} workspace`,
    );

    await assert.rejects(
      receiveVendorUpload(db as unknown as Firestore, minted.link, { fileName: 'bill.pdf', fileUrl: VALID_PDF }, now),
      (err: unknown) => err instanceof VendorUploadError && err.status === 404 && err.code === 'NOT_FOUND',
      `receiveVendorUpload must reject ${label} workspace`,
    );
    assert.equal(db.entries('documents').length, 0, `${label} must not store a document`);
    assert.equal(db.entries(VENDOR_UPLOADS).length, 0, `${label} must not store a vendor upload`);
  }
});

test('a pending vendor upload file cannot be removed or overwritten before acceptance or rejection', async () => {
  const db = new MemoryDb();
  const ws = 'ws_vpending';
  const now = new Date('2026-12-20T12:00:00Z');
  seedWorkspace(db, ws, { currency: 'USD' });
  db.seed(`vendors/${ws}_v`, { id: `${ws}_v`, workspaceId: ws, name: 'Paper Co' });
  const minted = mintVendorLink({ workspaceId: ws, vendorId: `${ws}_v`, createdBy: owner.uid, days: 30, now });
  db.seed(`${VENDOR_LINKS}/${minted.link.id}`, minted.link as unknown as Record<string, unknown>);

  const live = await findLiveVendorLink(db as unknown as Firestore, minted.token, now);
  assert.ok(live);
  await receiveVendorUpload(db as unknown as Firestore, live, { fileName: 'bill.pdf', fileUrl: VALID_PDF }, now);

  const [uploadEntry] = db.entries(VENDOR_UPLOADS);
  const documentId = String(uploadEntry.data.documentId);
  assert.ok(db.read(`documents/${documentId}`), 'uploaded document exists');

  const removeRes = await runRegisteredCommand(
    fakeRequest(owner, { workspaceId: ws, input: { id: documentId } }),
    { definition: documentRemoveCommand, workspaceId: ws, input: { id: documentId } },
    runnerDependencies(db),
  );
  assert.equal(removeRes.ok, false, 'pending vendor upload document must not be deleted');
  if (!removeRes.ok) {
    assert.equal(removeRes.status, 409);
    assert.equal(removeRes.code, 'PENDING_VENDOR_UPLOAD');
  }
  assert.ok(db.read(`documents/${documentId}`), 'document remains stored while upload is pending');

  // Preview refuses too
  await assert.rejects(
    documentRemoveCommand.preview!(
      { db: db as unknown as Firestore, workspaceId: ws, workspace: db.read(`workspaces/${ws}`)!, actor: owner.uid, role: 'owner', afterCommit: () => {} } as never,
      { id: documentId },
    ),
    (err: { status?: number; code?: string }) => err.status === 409 && err.code === 'PENDING_VENDOR_UPLOAD',
  );

  // Overwriting the pending file bytes via document.save is also refused
  const otherPdf = `data:application/pdf;base64,${Buffer.from('%PDF-1.4\n%other\ntrailer<<>>\n%%EOF\n', 'latin1').toString('base64')}`;
  const replaceRes = await runRegisteredCommand(
    fakeRequest(owner, { workspaceId: ws, input: { id: documentId, fileUrl: otherPdf } }),
    { definition: documentSaveCommand, workspaceId: ws, input: { id: documentId, fileUrl: otherPdf } },
    runnerDependencies(db),
  );
  assert.equal(replaceRes.ok, false, 'pending vendor upload file bytes must not be replaced');
  if (!replaceRes.ok) {
    assert.equal(replaceRes.status, 409);
    assert.equal(replaceRes.code, 'PENDING_VENDOR_UPLOAD');
  }

  // Once the upload is rejected (or accepted), the file is no longer pending and can be removed
  db.seed(`${VENDOR_UPLOADS}/${uploadEntry.id}`, { ...uploadEntry.data, status: 'rejected' });
  const afterReject = await runRegisteredCommand(
    fakeRequest(owner, { workspaceId: ws, input: { id: documentId } }),
    { definition: documentRemoveCommand, workspaceId: ws, input: { id: documentId } },
    runnerDependencies(db),
  );
  assert.equal(afterReject.ok, true);
  assert.equal(db.read(`documents/${documentId}`), undefined);
});

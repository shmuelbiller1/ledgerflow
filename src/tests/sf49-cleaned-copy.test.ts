import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import type { AddressInfo } from 'node:net';
import { PDFDocument } from 'pdf-lib';
import { getCleanedPdfCopy } from '../areas/platform/server/cleanedPdfCopy';
import { attachmentRouter } from '../server/routes/attachmentRoutes';
import { HttpError } from '../server/auth/requestUser';
import { Firestore } from '../server/db/pgFirestore';
import { MemoryDb, owner, seedWorkspace } from './helpers/commandTestUtils';

const dataUrl = (bytes: Buffer) => `data:application/pdf;base64,${bytes.toString('base64')}`;

async function smallPdf(): Promise<Buffer> {
  const pdf = await PDFDocument.create();
  pdf.addPage([200, 200]);
  return Buffer.from(await pdf.save({ useObjectStreams: false }));
}

test('SF-49: a cleaned copy downloads for readers of the book and is refused for another company', async () => {
  const bytes = await smallPdf();
  const db = new MemoryDb();
  seedWorkspace(db, 'ws_clean_readers', {
    uid: 'owner-a',
    members: ['owner-a', 'viewer-a', 'bookkeeper-a'],
    roles: { 'owner-a': 'owner', 'viewer-a': 'viewer', 'bookkeeper-a': 'bookkeeper' },
  });
  seedWorkspace(db, 'ws_clean_other', {
    uid: 'owner-b',
    members: ['owner-b'],
    roles: { 'owner-b': 'owner' },
  });
  db.seed('documents/doc-clean-a', {
    workspaceId: 'ws_clean_readers', uid: 'owner-a', name: 'invoice.pdf',
    fileUrl: dataUrl(bytes), mimeType: 'application/pdf', pdfCleaned: true, pdfCleanedItems: ['hidden-file'],
  });
  db.seed('documents/doc-plain-a', {
    workspaceId: 'ws_clean_readers', uid: 'owner-a', name: 'plain.pdf',
    fileUrl: dataUrl(bytes), mimeType: 'application/pdf',
  });

  for (const uid of ['owner-a', 'viewer-a', 'bookkeeper-a']) {
    const copy = await getCleanedPdfCopy(db as never, 'ws_clean_readers', 'doc-clean-a', uid);
    assert.deepEqual(copy.bytes, bytes, `${uid} may read the cleaned copy`);
    assert.equal(copy.fileName, 'invoice-cleaned.pdf');
  }

  const refusal = async (workspaceId: string, docId: string, uid: string) =>
    getCleanedPdfCopy(db as never, workspaceId, docId, uid).then(() => undefined, (err: unknown) => err);
  const otherCompany = await refusal('ws_clean_readers', 'doc-clean-a', 'owner-b');
  assert.ok(otherCompany instanceof HttpError);
  assert.equal(otherCompany.status, 403);
  assert.equal(otherCompany.message, 'Forbidden');

  const wrongBook = await refusal('ws_clean_other', 'doc-clean-a', 'owner-b');
  assert.ok(wrongBook instanceof HttpError);
  assert.equal(wrongBook.status, 404);
  assert.equal(wrongBook.message, 'This document is not in the selected workspace.');

  const plain = await refusal('ws_clean_readers', 'doc-plain-a', 'owner-a');
  assert.ok(plain instanceof HttpError);
  assert.equal(plain.status, 404);
  assert.equal(plain.message, 'This file does not have a cleaned copy');

  const caller = await getCleanedPdfCopy(db as never, 'ws_clean_readers', 'doc-clean-a', owner.uid).then(() => undefined, (err: unknown) => err);
  assert.ok(caller instanceof HttpError);
  assert.equal(caller.status, 403);
});

test('SF-49: the cleaned-copy route serves readers and refuses another company, a plain file and a signed-out caller', async () => {
  const bytes = await smallPdf();
  const db = new MemoryDb();
  seedWorkspace(db, 'ws_route_readers', {
    uid: 'owner-a', members: ['owner-a', 'viewer-a'], roles: { 'owner-a': 'owner', 'viewer-a': 'viewer' },
  });
  seedWorkspace(db, 'ws_route_other', { uid: 'owner-b', members: ['owner-b'], roles: { 'owner-b': 'owner' } });
  db.seed('documents/doc-route-clean', {
    workspaceId: 'ws_route_readers', uid: 'owner-a', name: 'invoice.pdf',
    fileUrl: dataUrl(bytes), mimeType: 'application/pdf', pdfCleaned: true,
  });
  db.seed('documents/doc-route-plain', {
    workspaceId: 'ws_route_readers', uid: 'owner-a', name: 'plain.pdf', fileUrl: dataUrl(bytes), mimeType: 'application/pdf',
  });
  const originalCollection = Firestore.prototype.collection;
  Firestore.prototype.collection = function (this: Firestore, name: string) {
    return db.collection(name) as unknown as ReturnType<Firestore['collection']>;
  } as typeof Firestore.prototype.collection;
  const app = express();
  app.use((req, _res, next) => {
    const uid = req.header('x-test-uid');
    if (uid) (req as unknown as { user: { uid: string } }).user = { uid };
    next();
  });
  app.use('/api/v1/workspaces/:workspaceId/attachments', attachmentRouter);
  const server = app.listen(0);
  try {
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const get = (ws: string, id: string, uid?: string) => fetch(`${base}/api/v1/workspaces/${ws}/attachments/${id}/cleaned-copy`,
      { headers: uid ? { 'x-test-uid': uid } : {} });
    const ok = await get('ws_route_readers', 'doc-route-clean', 'viewer-a');
    assert.equal(ok.status, 200);
    assert.equal(ok.headers.get('content-type'), 'application/pdf');
    assert.match(ok.headers.get('content-disposition') ?? '', /filename="invoice-cleaned\.pdf"/);
    assert.equal(ok.headers.get('cache-control'), 'no-store');
    assert.equal(ok.headers.get('x-content-type-options'), 'nosniff');
    assert.deepEqual(Buffer.from(await ok.arrayBuffer()), bytes);

    const signedOut = await get('ws_route_readers', 'doc-route-clean');
    assert.equal(signedOut.status, 403);
    assert.deepEqual(await signedOut.json(), { status: 'error', message: 'Forbidden' });

    const other = await get('ws_route_readers', 'doc-route-clean', 'owner-b');
    assert.equal(other.status, 403);
    assert.deepEqual(await other.json(), { status: 'error', message: 'Forbidden' });

    const plain = await get('ws_route_readers', 'doc-route-plain', 'owner-a');
    assert.equal(plain.status, 404);
    assert.deepEqual(await plain.json(), { status: 'error', message: 'This file does not have a cleaned copy' });
  } finally {
    Firestore.prototype.collection = originalCollection;
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { PDFDocument } from 'pdf-lib';
import { getCleanedPdfCopy } from '../server/services/cleanedPdfCopy';
import { HttpError } from '../server/auth/requestUser';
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

import { HttpError } from '../../../server/auth/requestUser';
import { validateWorkspaceMember, type Firestore } from '../../../server/db/firestore';

export interface CleanedPdfCopy {
  bytes: Buffer;
  /** A download name derived from the stored file name. */
  fileName: string;
}

/**
 * SF-49: the cleaned copy of a stored PDF, only for a person who may read that book.
 * Another company's book is refused before its files are looked at; a file in another book
 * is refused with the plain workspace message.
 */
export async function getCleanedPdfCopy(
  db: Firestore,
  workspaceId: string,
  attachmentId: string,
  uid: string,
): Promise<CleanedPdfCopy> {
  if (!uid) throw new HttpError('Forbidden', 403);
  if (!workspaceId || !attachmentId) throw new HttpError('This document is not in the selected workspace.', 404);
  try {
    await validateWorkspaceMember(db, workspaceId, { uid });
  } catch (err) {
    const message = err instanceof Error ? err.message : '';
    if (/not found/i.test(message)) throw new HttpError('Workspace not found', 404);
    throw new HttpError('Forbidden', 403);
  }

  const snap = await db.collection('documents').doc(attachmentId).get();
  const row = snap.data() as Record<string, unknown> | undefined;
  if (!snap.exists || !row || row.workspaceId !== workspaceId) {
    throw new HttpError('This document is not in the selected workspace.', 404);
  }
  if (row.pdfCleaned !== true) throw new HttpError('This file does not have a cleaned copy', 404);
  const fileUrl = typeof row.fileUrl === 'string' ? row.fileUrl.trim() : '';
  const match = /^data:application\/pdf;base64,([A-Za-z0-9+/=\s]+)$/i.exec(fileUrl);
  if (!match) throw new HttpError('This file does not have a cleaned copy', 404);
  const bytes = Buffer.from(match[1].replace(/\s+/g, ''), 'base64');
  if (bytes.length < 5 || !bytes.subarray(0, 5).equals(Buffer.from('%PDF-'))) {
    throw new HttpError('This file does not have a cleaned copy', 404);
  }
  const storedName = typeof row.name === 'string' && row.name.trim() ? row.name.trim() : 'document.pdf';
  const fileName = /\.pdf$/i.test(storedName) ? storedName.replace(/\.pdf$/i, '-cleaned.pdf') : `${storedName}-cleaned.pdf`;
  return { bytes, fileName };
}

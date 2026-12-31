import { toast } from 'sonner';
import { getIdToken } from '../firebase';
import { PRINT_PAPER_STORAGE_KEY, isPrintPaper, type PrintPaper } from '../lib/printPaper';
import { tradeWords } from '../locales/areas/trade-words';
import { serverAnswer } from '../locales/serverAnswer';

/**
 * H-11/H-12 (#1222): the paper these print on is the one the person chose for reports (A-218,
 * PrintLayoutControl remembers it per browser); A4 when they never chose. Read here from the leaf
 * module, so this path does not pull the print measuring or the `@page` rule into the bundle.
 */
function chosenPaper(paper?: PrintPaper): PrintPaper {
  if (paper) return paper;
  try {
    const saved = typeof localStorage === 'undefined' ? null : localStorage.getItem(PRINT_PAPER_STORAGE_KEY);
    return isPrintPaper(saved) ? saved : 'a4';
  } catch {
    return 'a4';
  }
}

/** A statement's period and, for C-78, the one entity label it is for (left out = the whole account). */
export interface StatementPdfScope { startDate?: string; endDate?: string; entity?: string }

/** Every document the server can print (documentRoutes.ts PDF_TYPES; BA-08). */
export type PdfDocumentKind = 'invoice' | 'estimate' | 'creditNote' | 'payment' | 'statement' | 'purchaseOrder' | 'bill' | 'vendorCredit' | 'cheque';

async function requestDocumentPdfResponse(
  type: PdfDocumentKind,
  id: string,
  workspaceId: string,
  period?: StatementPdfScope,
  options?: { preview?: boolean; paper?: PrintPaper }
): Promise<Response> {
  if (!workspaceId) throw new Error(tradeWords.t('documentDownloads.workspaceIdRequiredGeneratePdf'));
  if (!id) throw new Error(tradeWords.t('documentDownloads.documentIdRequired'));

  const token = await getIdToken().catch(() => null);
  const headers: Record<string, string> = {};
  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }

  const query = new URLSearchParams({ workspaceId });
  if (period?.startDate) query.set('startDate', period.startDate);
  if (period?.endDate) query.set('endDate', period.endDate);
  if (period?.entity) query.set('entity', period.entity);
  if (options?.preview) query.set('preview', '1');
  query.set('paper', chosenPaper(options?.paper));
  const res = await fetch(`/api/v1/documents/${type}/${encodeURIComponent(id)}/pdf?${query}`, {
    headers
  });

  if (!res.ok) {
    const errorData = await res.json().catch(() => ({}));
    throw new Error(errorData.message || tradeWords.t('documentDownloads.serverReturnedFailedGenerateDocument', { status: res.status }));
  }

  return res;
}

export async function fetchDocumentPdfBlob(
  type: PdfDocumentKind,
  id: string,
  workspaceId: string,
  period?: StatementPdfScope,
  options?: { preview?: boolean; paper?: PrintPaper }
): Promise<Blob> {
  const res = await requestDocumentPdfResponse(type, id, workspaceId, period, options);
  return await res.blob();
}

export async function fetchDocumentPdfPreview(
  type: PdfDocumentKind,
  id: string,
  workspaceId: string,
  period?: StatementPdfScope
): Promise<{ blob: Blob; previewOnly: boolean }> {
  const res = await requestDocumentPdfResponse(type, id, workspaceId, period, { preview: true });
  const previewOnly = res.headers?.get?.('X-Preview-Only') === '1';
  return { blob: await res.blob(), previewOnly };
}

export async function downloadDocumentPdf(
  type: PdfDocumentKind,
  id: string,
  workspaceId: string,
  filename?: string,
  period?: StatementPdfScope
): Promise<void> {
  const toastId = toast.loading(tradeWords.t('documentDownloads.generatingDocumentPdf'));
  try {
    const blob = await fetchDocumentPdfBlob(type, id, workspaceId, period);
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename || `${type}_${id}.pdf`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 10000);
    toast.success(tradeWords.t('documentDownloads.pdfDownloadedSuccessfully'), { id: toastId });
  } catch (err) {
    toast.error((err as Error).message || tradeWords.t('documentDownloads.failedDownloadPdf'), { id: toastId });
  }
}

/** Downloads several documents of one kind as PDFs in one zip file (Y-18). */
export async function downloadDocumentsZip(type: Exclude<PdfDocumentKind, 'statement'>, ids: string[], workspaceId: string, paper?: PrintPaper): Promise<void> {
  const res = await fetch('/api/v1/documents/zip', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${await getIdToken()}` },
    body: JSON.stringify({ workspaceId, type, ids, paper: chosenPaper(paper) }),
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(serverAnswer(data.message) || tradeWords.t('documentDownloads.pdfsCouldNotBeDownloaded'));
  }
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${type}s_${ids.length}.zip`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

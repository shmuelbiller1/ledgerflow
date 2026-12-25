import { useDialog } from '../../hooks/useDialog';
import React, { useEffect, useState } from 'react';
import { X, Download, ExternalLink, Loader2, AlertCircle, FileText } from 'lucide-react';
import { toast } from 'sonner';
import { downloadDocumentPdf, fetchDocumentPdfPreview, type PdfDocumentKind, type StatementPdfScope } from '../../services/documentDownloads';
import { uiWords } from '../../locales/areas/ui';
import { useArea } from '../../locales/useArea';

export type { PdfDocumentKind };

export interface PdfPreviewModalProps {
  isOpen: boolean;
  onClose: () => void;
  title: string;
  documentType: PdfDocumentKind;
  documentId: string;
  workspaceId: string;
  filename?: string;
  /** statement only: the period shown on screen (ISS-141) and, for C-78, the entity chosen there */
  period?: StatementPdfScope;
}

export default function PdfPreviewModal({
  isOpen,
  onClose,
  title,
  documentType,
  documentId,
  workspaceId,
  filename,
  period
}: PdfPreviewModalProps) {
  const t = useArea(uiWords);
  const { dialogProps: overlayDialogProps, titleId: overlayTitleId } = useDialog(onClose, isOpen);
  const [blobUrl, setBlobUrl] = useState<string | null>(null);
  const [previewOnly, setPreviewOnly] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const periodStartDate = period?.startDate;
  const periodEndDate = period?.endDate;
  const periodEntity = period?.entity;

  useEffect(() => {
    let isMounted = true;
    void Promise.resolve().then(async () => {
      if (!isMounted) return;
      if (!isOpen || !documentId || !workspaceId) {
        setBlobUrl(null);
        setPreviewOnly(false);
        return;
      }

      setIsLoading(true);
      setError(null);
      setPreviewOnly(false);
      try {
        const { blob, previewOnly: serverHonoredPreview } = await fetchDocumentPdfPreview(documentType, documentId, workspaceId, { startDate: periodStartDate, endDate: periodEndDate, entity: periodEntity });
        if (!isMounted) return;
        setPreviewOnly(serverHonoredPreview);
        setBlobUrl(URL.createObjectURL(blob));
        setIsLoading(false);
      } catch (err: unknown) {
        if (!isMounted) return;
        setError((err as Error).message || uiWords.t('pdfPreviewModal.failedLoadPdfPreview'));
        setIsLoading(false);
      }
    });

    return () => { isMounted = false; };
  }, [isOpen, documentType, documentId, workspaceId, periodStartDate, periodEndDate, periodEntity]);

  // Revoke the previous URL whenever the preview changes or unmounts, without retriggering the fetch.
  useEffect(() => () => {
    if (blobUrl) URL.revokeObjectURL(blobUrl);
  }, [blobUrl]);

  if (!isOpen) return null;

  const downloadName = filename || `${documentType}_${documentId}.pdf`;

  const handleDownload = () => {
    // Reuse the preview blob unless the server signaled X-Preview-Only: 1 (patch 03),
    // so an unpatched server does not downgrade the downloaded file to a 'copy'.
    if (blobUrl && !previewOnly) {
      const a = document.createElement('a');
      a.href = blobUrl;
      a.download = downloadName;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      toast.success(t('pdfPreviewModal.pdfDownloaded'));
      return;
    }
    void downloadDocumentPdf(documentType, documentId, workspaceId, downloadName, period);
  };

  const handleOpenNewTab = () => {
    if (blobUrl) {
      window.open(blobUrl, '_blank');
    }
  };

  return (
    <div {...overlayDialogProps} className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4 animate-in fade-in duration-200 print:static print:block print:overflow-visible print:bg-white print:p-0 print:backdrop-blur-none">
      {/* A-271: a printed preview is the document on the paper, not a dialog around it */}
      <div data-print-root data-print-preview className="bg-[var(--panel)] border border-[var(--line)] rounded-2xl shadow-2xl w-full max-w-4xl max-h-[92vh] flex flex-col overflow-hidden print:max-h-none print:overflow-visible print:rounded-none print:border-0 print:shadow-none print:w-full print:max-w-none">
        {/* Header */}
        <div data-print-hide className="flex items-center justify-between px-6 py-4 border-b border-[var(--line)] bg-[var(--surface)]/50 dark:bg-[var(--surface)]/50">
          <div className="flex items-center gap-3">
            <div className="p-2 bg-[var(--brass-soft)] text-[var(--brass-text)] dark:text-[var(--brass-text)] rounded-xl">
              <FileText aria-hidden="true" className="w-5 h-5" />
            </div>
            <div>
              <h2 id={overlayTitleId} className="font-bold text-[var(--text)] text-base leading-tight">{title}</h2>
              <p className="text-xs text-[var(--muted)] dark:text-[var(--faint)] font-mono mt-0.5">{downloadName}</p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            {blobUrl && (
              <>
                <button aria-label={t('pdfPreviewModal.openNewTab')}
                  type="button"
                  onClick={handleOpenNewTab}
                  className="p-2 text-[var(--muted)] hover:text-[var(--text)] hover:bg-[var(--elevated)] rounded-lg transition-colors"
                  title={t('pdfPreviewModal.openNewTab')}
                >
                  <ExternalLink aria-hidden="true" className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={handleDownload}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold bg-[var(--brass)] hover:bg-[var(--brass-hover)] text-[var(--on-brass)] rounded-lg transition-colors shadow-xs"
                >
                  <Download aria-hidden="true" className="w-4 h-4" />
                  <span>{t('pdfPreviewModal.downloadPdf')}</span>
                </button>
              </>
            )}
            <button
              type="button"
              onClick={onClose}
              className="dialog-close p-2 text-[var(--faint)] hover:text-[var(--text)] dark:hover:text-[var(--faint)] hover:bg-[var(--elevated)] rounded-lg transition-colors ml-2"
              aria-label={t('deepSearchBar.close')}
            >
              <X aria-hidden="true" className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Content Body */}
        <div className="flex-1 min-h-[550px] bg-[var(--surface)] dark:bg-[var(--surface)] p-4 flex items-center justify-center overflow-hidden">
          {isLoading ? (
            <div className="flex flex-col items-center gap-3 text-[var(--muted)]">
              <Loader2 aria-hidden="true" className="w-8 h-8 animate-spin text-[var(--brass-text)]" />
              <p className="text-sm font-medium">{t('pdfPreviewModal.generatingPdfDocument')}</p>
            </div>
          ) : error ? (
            <div className="flex flex-col items-center gap-3 max-w-md text-center p-6 bg-[var(--panel)] rounded-xl border border-[var(--neg)]/30 dark:border-[var(--neg)]/30/50 shadow-sm">
              <AlertCircle aria-hidden="true" className="w-8 h-8 text-[var(--neg)]" />
              <p className="text-sm font-semibold text-[var(--text)]">{t('pdfPreviewModal.unableRenderPdf')}</p>
              <p className="text-xs text-[var(--muted)] dark:text-[var(--faint)]">{error}</p>
              <button
                type="button"
                onClick={() => {
                  setError(null);
                  setIsLoading(true);
                  setPreviewOnly(false);
                  void fetchDocumentPdfPreview(documentType, documentId, workspaceId, period)
                    .then(({ blob, previewOnly: serverHonoredPreview }) => {
                      const url = URL.createObjectURL(blob);
                      setPreviewOnly(serverHonoredPreview);
                      setBlobUrl(url);
                      setIsLoading(false);
                    })
                    .catch((err) => {
                      setError((err as Error).message || t('pdfPreviewModal.retryFailed'));
                      setIsLoading(false);
                    });
                }}
                className="mt-2 px-3 py-1.5 text-xs font-semibold bg-[var(--contrast-bg)] dark:bg-[var(--contrast-bg)] text-[var(--contrast-fg)] dark:text-[var(--contrast-fg)] rounded-lg"
              >
                {t('pdfPreviewModal.retry')}
              </button>
            </div>
          ) : blobUrl ? (
            <iframe
              src={blobUrl}
              title={title}
              className="w-full h-full min-h-[550px] rounded-lg border border-[var(--line)] bg-white shadow-inner"
            />
          ) : null}
        </div>
      </div>
    </div>
  );
}

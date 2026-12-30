import React, { useEffect, useRef, useState } from 'react';
import { Eye, Paperclip, X } from 'lucide-react';
import { toast } from 'sonner';
import { useDialog } from '../../hooks/useDialog';
import {
  MAX_FILES_AT_ONCE,
  attachmentPreviewKind,
  attachmentProblem,
  formatBytes,
} from '../../lib/attachments';
import { safeEmbeddedDocumentUrl } from '../../lib/documentUrl';
import { commonWords } from '../../locales/areas/common';
import { useArea } from '../../locales/useArea';

export interface StagedAttachmentsFieldProps {
  inputId: string;
  label: string;
  /** Singular noun used in accessible list & caption ("invoice", "bill", "journal entry"). */
  recordNoun: string;
  files: File[];
  setFiles: React.Dispatch<React.SetStateAction<File[]>>;
  invalid?: boolean;
  describedBy?: string;
  fieldError?: React.ReactNode;
}

const stagedFileKeys = new WeakMap<File, string>();
let nextStagedFileKey = 0;
function stagedFileKey(file: File): string {
  let key = stagedFileKeys.get(file);
  if (!key) { key = `staged-file-${++nextStagedFileKey}`; stagedFileKeys.set(file, key); }
  return key;
}

interface StagedPreviewState {
  name: string;
  fileUrl: string;
  mimeType: string;
}

function canStagePreviewMime(file: File): boolean {
  const mime = String(file.type || '').toLowerCase();
  return mime === 'application/pdf' || mime === 'image/jpeg' || mime === 'image/png' || mime === 'image/webp';
}

function readStagedDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error(commonWords.t('stagedAttachmentsField.couldNotRead', { name: file.name })));
    reader.readAsDataURL(file);
  });
}

/**
 * Shared pre-save drag-and-drop + safe sandboxed preview control for unsaved documents and entries (A-183).
 * Enforces the same 700 KB / non-empty rules and PDF/JPEG/PNG/WebP sandboxed preview as `AttachmentsPanel`,
 * while honestly stating that staged files are written only when the parent record is saved.
 */
export default function StagedAttachmentsField({
  inputId,
  label,
  recordNoun,
  files,
  setFiles,
  invalid,
  describedBy,
  fieldError,
}: StagedAttachmentsFieldProps) {
  const t = useArea(commonWords);
  const [dragActive, setDragActive] = useState(false);
  const [preview, setPreview] = useState<StagedPreviewState | null>(null);
  const mounted = useRef(false);
  const previewRequest = useRef(0);
  const closePreview = () => { previewRequest.current += 1; setPreview(null); };

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; previewRequest.current += 1; };
  }, []);

  const stagePicked = (picked: ArrayLike<File> | null) => {
    const incoming = picked ? Array.from(picked) : [];
    if (!incoming.length) return;
    const accepted: File[] = [];
    const refused: string[] = [];
    for (const file of incoming.slice(0, MAX_FILES_AT_ONCE)) {
      const problem = attachmentProblem(file);
      if (problem) refused.push(problem);
      else accepted.push(file);
    }
    if (incoming.length > MAX_FILES_AT_ONCE) {
      refused.push(t('stagedAttachmentsField.onlyFirstFilesWereStaged', { maxFilesAtOnce: MAX_FILES_AT_ONCE }));
    }
    if (refused.length > 0) {
      toast.error(refused.join('; '));
    }
    if (accepted.length > 0) {
      setFiles(prev => [...prev, ...accepted]);
    }
  };

  const openPreview = async (file: File) => {
    const problem = attachmentProblem(file);
    if (problem) {
      toast.error(problem);
      return;
    }
    const request = ++previewRequest.current;
    try {
      const fileUrl = await readStagedDataUrl(file);
      if (!mounted.current || request !== previewRequest.current) return;
      const mimeType = String(file.type || '').toLowerCase();
      if (!attachmentPreviewKind({ mimeType, fileUrl })) {
        toast.error(t('stagedAttachmentsField.cannotBeSafelyPreviewedInline', { name: file.name }));
        return;
      }
      setPreview({ name: file.name, fileUrl, mimeType });
    } catch (err) {
      if (mounted.current && request === previewRequest.current) {
        toast.error(err instanceof Error ? err.message : String(err));
      }
    }
  };

  const { dialogProps, titleId } = useDialog(closePreview, Boolean(preview));
  const previewSrc = preview ? safeEmbeddedDocumentUrl(preview.fileUrl) : null;
  const previewKind = preview ? attachmentPreviewKind(preview) : null;

  return (
    <>
      <div className="space-y-2">
        <label htmlFor={inputId} className="micro-label flex items-center gap-1.5">
          <Paperclip className="w-3.5 h-3.5" aria-hidden="true" />
          {label}
        </label>
        <label
          htmlFor={inputId}
          data-testid={`${inputId}-dropzone`}
          onDragEnter={e => { e.preventDefault(); setDragActive(true); }}
          onDragOver={e => { e.preventDefault(); setDragActive(true); }}
          onDragLeave={e => {
            if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragActive(false);
          }}
          onDrop={e => {
            e.preventDefault();
            setDragActive(false);
            stagePicked(e.dataTransfer.files);
          }}
          className={`cursor-pointer flex flex-col items-center justify-center gap-1 w-full px-4 py-3 bg-[var(--ink)] border-2 border-dashed rounded-xl transition-colors ${
            dragActive
              ? 'border-[var(--brass)] bg-[var(--brass-soft)]'
              : 'border-[var(--line)] dark:border-[var(--line)] hover:bg-[var(--surface)] dark:hover:bg-[var(--surface)]/40'
          }`}
        >
          <span className="text-xs font-bold text-[var(--muted)] dark:text-[var(--faint)] uppercase tracking-widest">
            {t('stagedAttachmentsField.dropFilesHereSelectFiles')}
          </span>
          <span className="text-xs text-[var(--muted)]">
            {t('stagedAttachmentsField.up700KbPerFile')}
          </span>
          <input
            id={inputId}
            aria-invalid={invalid}
            aria-describedby={describedBy}
            type="file"
            multiple
            className="hidden"
            onChange={e => {
              stagePicked(e.target.files);
              e.target.value = '';
            }}
          />
          {fieldError}
        </label>
        <p className="text-xs text-[var(--muted)]">{t('pdfCleaned.beforeSave')}</p>

        {files.length > 0 && (
          <ul className="space-y-1.5 mt-2" aria-label={t('stagedAttachmentsField.filesKeep', { recordNoun })}>
            {files.map((f, idx) => (
              <li
                key={stagedFileKey(f)}
                className="flex items-center justify-between gap-2 px-3 py-1.5 bg-[var(--surface)] dark:bg-[var(--surface)]/70 text-[var(--text)] dark:text-[var(--faint)] text-xs rounded-lg"
              >
                <div className="min-w-0 flex items-center gap-2 truncate">
                  <bdi className="font-medium truncate">{f.name}</bdi>
                  <span className="text-[var(--muted)] shrink-0">({formatBytes(f.size)})</span>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  {canStagePreviewMime(f) && (
                    <button
                      type="button"
                      onClick={() => { void openPreview(f); }}
                      aria-label={t('stagedAttachmentsField.preview', { name: f.name })}
                      className="p-1 text-[var(--muted)] hover:text-[var(--brass-text)] rounded"
                      title={t('stagedAttachmentsField.preview', { name: f.name })}
                    >
                      <Eye size={13} aria-hidden="true" />
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => { closePreview(); setFiles(prev => prev.filter((_, i) => i !== idx)); }}
                    aria-label={t('stagedAttachmentsField.dontAttach', { name: f.name })}
                    className="p-1 text-[var(--faint)] hover:text-[var(--neg)] rounded"
                  >
                    <X size={13} aria-hidden="true" />
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
        {files.length > 0 && (
          <p className="text-xs text-[var(--muted)]">{t('stagedAttachmentsField.keptWhenYouSave', { recordNoun })}</p>
        )}
      </div>

      {preview && previewKind && previewSrc && (
        <div
          {...dialogProps}
          className="fixed inset-0 z-[260] flex items-center justify-center bg-black/60 p-4"
        >
          <div
            className="w-full max-w-3xl max-h-[85vh] rounded-xl bg-[var(--surface)] border border-[var(--line)] shadow-xl flex flex-col overflow-hidden"
          >
            <div className="flex items-center justify-between gap-2 px-4 py-3 border-b border-[var(--line)]">
              <h4 id={titleId} className="text-sm font-semibold text-[var(--text)] truncate">
                <bdi>{preview.name}</bdi>
              </h4>
              <button
                type="button"
                aria-label={t('stagedAttachmentsField.closePreview')}
                onClick={closePreview}
                className="dialog-close p-1.5 rounded text-[var(--muted)] hover:text-[var(--text)]"
              >
                <X className="w-4 h-4" aria-hidden="true" />
              </button>
            </div>
            <div className="p-4 overflow-auto flex-1 flex items-center justify-center bg-[var(--surface)]/5">
              {previewKind === 'image' ? (
                <img src={previewSrc} alt={preview.name} className="max-h-[70vh] max-w-full object-contain rounded" />
              ) : (
                <iframe
                  title={t('stagedAttachmentsField.preview2', { name: preview.name })}
                  src={previewSrc}
                  sandbox=""
                  className="w-full h-[70vh] rounded border border-[var(--line)] bg-white"
                />
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );
}

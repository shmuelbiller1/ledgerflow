import React, { useEffect, useId, useState } from 'react';
import { commonWords } from '../../../locales/areas/common';

import { ImagePlus, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { useAuthStore } from '../../../stores/useAuthStore';
import { useCurrentRole } from '../../../hooks/useCurrentRole';
import { type Attachment, MAX_ATTACHMENT_BYTES, formatBytes, mayRemoveAttachment } from '../../../lib/attachments';
import { ITEM_IMAGE_MIME_TYPES, itemImageProblem, itemImages, latestItemImage } from '../../../lib/itemImages';
import { attachFiles, attachSummary, loadAttachments, removeAttachment } from '../../../services/attachmentActions';
import { safeConfirm } from '../../../lib/utils';
import { safeEmbeddedDocumentUrl } from '../../../lib/documentUrl';
import { inventoryWords } from '../../../locales/areas/inventory';
import { useArea } from '../../../locales/useArea';

/** One optional, non-financial reference image for a saved inventory item. */
export default function ItemImagePanel({
  itemId, itemName, workspaceId, onChange,
}: {
  itemId: string;
  itemName: string;
  workspaceId: string;
  onChange?: () => void;
}) {
  const t = useArea(inventoryWords);
  const currentWorkspaceId = useAuthStore(state => state.currentWorkspaceId) || '';
  const isGuest = useAuthStore(state => state.isGuest);
  const uid = useAuthStore(state => state.user?.uid);
  const role = useCurrentRole();
  const canWrite = role === 'owner' || role === 'accountant' || role === 'bookkeeper';
  const inputId = useId();
  const [loaded, setLoaded] = useState<{ key: string; image?: Attachment; error?: string } | null>(null);
  const [actionError, setActionError] = useState<{ key: string; message: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const target = { collection: 'inventory' as const, id: itemId, label: t('itemImagePanel.item', { itemName }) };
  const isCurrentWorkspace = !isGuest && Boolean(workspaceId) && currentWorkspaceId === workspaceId;
  const loadKey = `${workspaceId}:${itemId}`;
  const loading = isCurrentWorkspace && loaded?.key !== loadKey;
  const image = loaded?.key === loadKey ? loaded.image : undefined;
  const loadError = loaded?.key === loadKey ? loaded.error || '' : '';
  const error = actionError?.key === loadKey ? actionError.message : loadError;
  const reportError = (message: string) => setActionError({ key: loadKey, message });

  useEffect(() => {
    if (!workspaceId || !itemId || !isCurrentWorkspace) return;
    let active = true;
    void loadAttachments(workspaceId, { collection: 'inventory', id: itemId }).then(files => {
      if (active) setLoaded({ key: loadKey, image: latestItemImage(files) });
    }).catch(cause => {
      if (active) setLoaded({ key: loadKey, error: cause instanceof Error ? cause.message : String(cause) });
    });
    return () => { active = false; };
  }, [workspaceId, itemId, isCurrentWorkspace, loadKey]);

  const upload = async (file?: File) => {
    if (!file || busy) return;
    if (!isCurrentWorkspace) { reportError(t('itemImagePanel.selectedItemFromDifferentWorkspace')); return; }
    if (!canWrite || !uid) { reportError(t('itemImagePanel.ownerAccountantBookkeeperCanChange')); return; }
    const problem = itemImageProblem(file);
    if (problem) { reportError(problem); return; }

    setBusy(true);
    setActionError(null);
    try {
      const existingImages = itemImages(await loadAttachments(workspaceId, { collection: 'inventory', id: itemId }));
      const result = await attachFiles(workspaceId, uid, target, [file]);
      if (result.saved.length !== 1 || result.refused.length) {
        reportError(attachSummary(result).message || t('itemImagePanel.imageWasNotSaved'));
        return;
      }
      const next = result.saved[0];
      // The new image is durably saved before the previous one is removed. A failed replacement
      // never leaves the item without its prior image.
      const cleanup = await Promise.allSettled(existingImages.map(oldImage => removeAttachment(workspaceId, oldImage.id)));
      const failedCleanupCount = cleanup.filter(r => r.status === 'rejected').length;
      const replacementWarning = failedCleanupCount
        ? (failedCleanupCount === 1 ? t('itemImagePanel.newImageWasSavedBut') : t('itemImagePanel.newImageWasSavedBut2', { failedCleanupCount }))
        : '';
      if (useAuthStore.getState().currentWorkspaceId === workspaceId) {
        setLoaded({ key: loadKey, image: next });
        if (replacementWarning) reportError(replacementWarning);
        onChange?.();
        if (replacementWarning) toast.warning(t('itemImagePanel.itemImageSavedPreviousImage'));
        else toast.success(t('itemImagePanel.itemImageSaved'));
      }
    } catch (cause) {
      reportError(cause instanceof Error ? cause.message : t('itemImagePanel.imageCouldNotBeSaved'));
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!image || busy || !isCurrentWorkspace || !mayRemoveAttachment(role, uid, image)) return;
    if (!safeConfirm(t('itemImagePanel.removeImageFrom', { itemName }))) return;
    setBusy(true);
    setActionError(null);
    try {
      await removeAttachment(workspaceId, image.id);
      setLoaded({ key: loadKey });
      onChange?.();
      toast.success(t('itemImagePanel.itemImageRemoved'));
    } catch (cause) {
      reportError(cause instanceof Error ? cause.message : t('itemImagePanel.imageCouldNotBeRemoved'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section aria-label={t('itemImagePanel.image', { itemName })} className="space-y-3">
      <div>
        <h3 className="text-sm font-semibold text-[var(--text)]">{t('itemImagePanel.itemImage')}</h3>
        <p className="text-xs text-[var(--muted)]">{t('itemImagePanel.optionalVisualReferenceShownInventory', { bytes: formatBytes(MAX_ATTACHMENT_BYTES) })}</p>
      </div>
      {isGuest && <p className="text-sm text-[var(--muted)]">{t('itemImagePanel.itemImagesAvailableSavedItems')}</p>}
      {!isGuest && !isCurrentWorkspace && <p role="alert" className="text-sm text-[var(--neg)]">{t('itemImagePanel.itemBelongsDifferentWorkspaceReopen')}</p>}
      {loading ? <p className="text-sm text-[var(--muted)]">{t('itemImagePanel.loadingItemImage')}</p> : image ? (
        <div className="flex flex-wrap items-center gap-3">
          {safeEmbeddedDocumentUrl(image.fileUrl)
            ? <img src={safeEmbeddedDocumentUrl(image.fileUrl) as string} alt={itemName} className="h-24 w-24 rounded-lg border border-[var(--line)] bg-[var(--panel)] object-contain" />
            : <p role="alert" className="text-xs text-[var(--neg)]">{t('itemImagePanel.imageHasAddressNotStored')}</p>}
          <div className="flex flex-col gap-2">
            <span className="max-w-60 truncate text-xs text-[var(--muted)]" title={image.name}><bdi>{image.name}</bdi></span>
            {canWrite && isCurrentWorkspace && (
              <label htmlFor={inputId} className="inline-flex min-h-11 cursor-pointer items-center rounded-md border border-[var(--line)] px-3 text-sm hover:bg-[var(--panel)] focus-within:outline focus-within:outline-2 focus-within:outline-offset-2">
                {busy ? t('itemImagePanel.saving') : t('itemImagePanel.chooseReplacementImage')}
              </label>
            )}
            {mayRemoveAttachment(role, uid, image) && isCurrentWorkspace && (
              <button type="button" disabled={busy} aria-busy={busy} onClick={() => void remove()} className="btn-tonal min-h-11 rounded-md px-3 text-sm font-normal">
                <Trash2 aria-hidden="true" size={15} /> {busy ? t('inventory.removing') : t('itemImagePanel.removeImage')}
              {busy && <span className="sr-only">{commonWords.t('loading')}</span>}</button>
            )}
          </div>
        </div>
      ) : canWrite && isCurrentWorkspace ? (
        <label htmlFor={inputId} className="inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-md border border-[var(--line)] px-3 text-sm hover:bg-[var(--panel)] focus-within:outline focus-within:outline-2 focus-within:outline-offset-2">
          <ImagePlus aria-hidden="true" size={16} /> {busy ? t('itemImagePanel.savingImage') : t('itemImagePanel.addItemImage')}
        </label>
      ) : null}
      {!isGuest && isCurrentWorkspace && !canWrite && !image && <p className="text-sm text-[var(--muted)]">{t('itemImagePanel.askOwnerAccountantBookkeeperAdd')}</p>}
      {canWrite && isCurrentWorkspace && (
        <input id={inputId} type="file" accept={ITEM_IMAGE_MIME_TYPES.join(',')} className="sr-only" aria-label={t('itemImagePanel.chooseImage', { itemName })} disabled={busy}
          onChange={event => { void upload(event.currentTarget.files?.[0]); event.currentTarget.value = ''; }} />
      )}
      {error && <p role="alert" className="text-sm text-[var(--neg)]">{error}</p>}
    </section>
  );
}

/** Loads image bytes only when an inventory row approaches the viewport. */
export function ItemImageThumb({ itemId, itemName, workspaceId, refreshKey = 0 }: {
  itemId: string;
  itemName: string;
  workspaceId: string;
  refreshKey?: number;
}) {
  const ref = React.useRef<HTMLSpanElement>(null);
  const currentWorkspaceId = useAuthStore(state => state.currentWorkspaceId) || '';
  const isGuest = useAuthStore(state => state.isGuest);
  const [loaded, setLoaded] = useState<{ key: string; image?: Attachment } | null>(null);
  const [visible, setVisible] = useState(typeof IntersectionObserver === 'undefined');
  const loadKey = `${workspaceId}:${itemId}:${refreshKey}`;
  const image = loaded?.key === loadKey ? loaded.image : undefined;

  useEffect(() => {
    const element = ref.current;
    if (!element || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) {
        setVisible(true);
        observer.disconnect();
      }
    }, { rootMargin: '120px' });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!visible || isGuest || !workspaceId || workspaceId !== currentWorkspaceId || !itemId) return;
    let active = true;
    void loadAttachments(workspaceId, { collection: 'inventory', id: itemId }).then(files => {
      if (active) setLoaded({ key: loadKey, image: latestItemImage(files) });
    }).catch(() => {
      if (active) setLoaded({ key: loadKey });
    });
    return () => { active = false; };
  }, [visible, workspaceId, itemId, refreshKey, loadKey, isGuest, currentWorkspaceId]);

  return (
    <span ref={ref} className="inline-flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-md border border-[var(--line)] bg-[var(--panel)] align-middle">
      {image && safeEmbeddedDocumentUrl(image.fileUrl)
        ? <img src={safeEmbeddedDocumentUrl(image.fileUrl) as string} alt={itemName} loading="lazy" className="h-full w-full object-cover" />
        : <ImagePlus aria-hidden="true" size={16} className="text-[var(--muted)]" />}
    </span>
  );
}

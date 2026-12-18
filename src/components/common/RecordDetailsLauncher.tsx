import React, { useEffect, useRef } from 'react';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { useAuthStore } from '../../stores/useAuthStore';
import { useUIStore } from '../../stores/useUIStore';
import { useRecordDetailsStore } from '../../stores/useRecordDetailsStore';
import { recordDetailContext } from '../../lib/recordDetailContext';
import type { DetailTarget } from '../../lib/recordDetails';
import { RecordDetailsDrawer } from './RecordDetailsDrawer';
export function RecordDetailsLauncher() {
  const context = useRef<DetailTarget | undefined>(undefined);
  useEffect(() => {
    const read = (element: Element | null) => recordDetailContext(element, useLedgerStore.getState());
    const blocked = () => { const ui = useUIStore.getState(); return useRecordDetailsStore.getState().open || ui.isCommandPaletteOpen || ui.isShortcutOverlayOpen; };
    const focus = (event: Event) => { if (event.target instanceof HTMLInputElement || event.target instanceof HTMLSelectElement || event.target instanceof HTMLTextAreaElement) context.current = read(event.target); };
    const key = (event: KeyboardEvent) => { if ((event.ctrlKey || event.metaKey) && event.altKey && event.code === 'KeyE' && !blocked()) { const auth = useAuthStore.getState(); if (!auth.user || !auth.currentWorkspaceId) return; event.preventDefault(); event.stopPropagation(); const element = document.activeElement; useRecordDetailsStore.getState().show(element instanceof HTMLInputElement || element instanceof HTMLSelectElement || element instanceof HTMLTextAreaElement ? read(element) : context.current); } };
    const openDetails = () => { const auth = useAuthStore.getState(); if (!auth.user || !auth.currentWorkspaceId || blocked()) return; useRecordDetailsStore.getState().show(context.current); };
    const reset = useAuthStore.subscribe((next, previous) => { if (next.user?.uid !== previous.user?.uid || next.currentWorkspaceId !== previous.currentWorkspaceId) context.current = undefined; });
    document.addEventListener('focusin', focus); document.addEventListener('change', focus); document.addEventListener('input', focus); document.addEventListener('keydown', key, true);
    window.addEventListener('ledgerflow:edit-details', openDetails);
    return () => { reset(); document.removeEventListener('focusin', focus); document.removeEventListener('change', focus); document.removeEventListener('input', focus); document.removeEventListener('keydown', key, true); window.removeEventListener('ledgerflow:edit-details', openDetails); };
  }, []);
  return <RecordDetailsDrawer />;
}

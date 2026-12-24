import React from 'react';
import { useAuthStore } from '../../stores/useAuthStore';
import { formatDate } from '../../lib/utils';
import { moveCurrency } from '../../locales/areas/move-currency';
import { useArea } from '../../locales/useArea';

/** Above books whose business moved to another home currency (#1319 ANY-8 b): they are read only, and the new ones are one click away. */
export default function MovedBooksBanner() {
  const t = useArea(moveCurrency);
  const moved = useAuthStore(s => s.getCurrentWorkspace())?.movedTo;
  const canOpen = useAuthStore(s => s.workspaces.some(w => w.id === moved?.workspaceId));
  if (!moved) return null;
  return (
    <div role="status" className="flex min-h-11 shrink-0 flex-wrap items-center gap-3 border-b border-[var(--line)] bg-[var(--panel)] px-4 py-2 text-xs text-[var(--text)]">
      <span>{t('banner', { date: formatDate(moved.date), currency: moved.currency })}</span>
      {canOpen && <button type="button" className="min-h-11 font-semibold underline" onClick={() => useAuthStore.getState().setCurrentWorkspaceId(moved.workspaceId)}>{t('openNew')}</button>}
    </div>
  );
}

import { useMemo, useState } from 'react';
import { X } from 'lucide-react';
import { toast } from 'sonner';
import { useDialog, useGuardedClose } from '../../../hooks/useDialog';
import type { InventoryItem } from '../../../types';
import { categoryCounts, renameCategoryPlan } from '../../../lib/itemCategories';
import { renameItemCategory } from '../../../lib/recordWrites';
import { useAuthStore } from '../../../stores/useAuthStore';
import { stockFieldClass } from './stockStyles';
import { inventoryWords } from '../../../locales/areas/inventory';
import { useArea } from '../../../locales/useArea';

interface CategoryManagerDialogProps {
  items: InventoryItem[];
  onClose: () => void;
}

/**
 * Rename, merge or remove an item category on every item at once (BA-05), in one database
 * transaction. Renaming to a category that already exists merges the two.
 */
export default function CategoryManagerDialog({ items, onClose }: CategoryManagerDialogProps) {
  const t = useArea(inventoryWords);
  const categories = useMemo(() => categoryCounts(items), [items]);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState<string | null>(null);
  const dirty = categories.some(({ name }) => drafts[name] !== undefined && drafts[name] !== name);
  const guardedClose = useGuardedClose(dirty, t('categoryManagerDialog.categoryChanges'), onClose, true);
  const requestClose = () => { if (saving !== null) return; guardedClose(); };
  const { dialogProps, titleId } = useDialog(requestClose, true);
  const workspaceId = useAuthStore(s => s.currentWorkspaceId);

  const apply = async (from: string, to: string) => {
    const plan = renameCategoryPlan(items, from, to);
    if (plan.ids.length === 0) return;
    setSaving(from);
    try {
      // `inventory.categoryrename` renames every item the server holds, not just the ones this page had loaded
      await renameItemCategory(workspaceId || '', from, plan.to, plan.ids);
      toast.success(plan.to
        ? (plan.ids.length === 1 ? t('categoryManagerDialog.1ItemMovedFrom', { from, to: plan.to }) : t('categoryManagerDialog.itemsMovedFrom', { count: plan.ids.length, from, to: plan.to }))
        : plan.ids.length === 1 ? t('categoryManagerDialog.removedFrom1Item', { from }) : t('categoryManagerDialog.removedFromItems', { from, count: plan.ids.length }));
      setDrafts(d => { const next = { ...d }; delete next[from]; return next; });
    } catch (err) {
      toast.error(t('categoryManagerDialog.categoriesNotChanged', { message: (err as Error).message }));
    } finally {
      setSaving(null);
    }
  };

  return (
    <div {...dialogProps} className="fixed inset-0 z-[210] flex items-center justify-center bg-black/50 p-4">
      <div className="bg-[var(--surface)] rounded-xl shadow-xl max-w-lg w-full max-h-[85vh] flex flex-col border border-[var(--line)]">
        <div className="flex items-center justify-between p-5 border-b border-[var(--line)]">
          <div>
            <h2 id={titleId} className="text-lg font-bold text-[var(--text)]">{t('categoryManagerDialog.itemCategories')}</h2>
            <p className="text-xs text-[var(--muted)]">{t('categoryManagerDialog.renameCategoryAllItsItems')}</p>
          </div>
          <button type="button" onClick={requestClose} aria-label={t('categoryManagerDialog.closeItemCategories')} className="dialog-close p-1 rounded-lg text-[var(--muted)] hover:text-[var(--text)]">
            <X aria-hidden="true" className="w-5 h-5" />
          </button>
        </div>
        <ul role="region" aria-label={t('categoryManagerDialog.categoryChanges')} tabIndex={0} className="p-5 space-y-3 overflow-y-auto">
          {categories.length === 0 && <li className="text-sm text-[var(--muted)]">{t('categoryManagerDialog.noCategoriesYetAddOne')}</li>}
          {categories.map(({ name, count }) => {
            const draft = drafts[name] ?? name;
            const plan = renameCategoryPlan(items, name, draft);
            return (
              <li key={name} className="flex flex-wrap items-center gap-2">
                <input aria-label={t('categoryManagerDialog.newName', { name })} value={draft} onChange={e => setDrafts(d => ({ ...d, [name]: e.target.value }))} className={`input-field ${stockFieldClass} flex-1 min-w-[10rem]`} />
                <span className="text-xs text-[var(--muted)] tabular-nums w-16">{count === 1 ? t('categoryManagerDialog.1Item') : t('categoryManagerDialog.items', { count })}</span>
                <button type="button" disabled={saving !== null || plan.ids.length === 0} aria-busy={saving !== null} onClick={() => apply(name, draft)}
                  className="px-3 py-2 text-xs font-semibold rounded-lg bg-[var(--pos)] text-[var(--on-pos)] disabled:opacity-100 disabled:cursor-not-allowed disabled:bg-[var(--surface)] disabled:text-[var(--muted)]">
                  {!plan.to ? t('categoryManagerDialog.remove') : plan.merges ? t('categoryManagerDialog.mergeInto', { to: plan.to }) : t('categoryManagerDialog.rename')}
                </button>
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
}

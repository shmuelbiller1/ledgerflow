import { runCommand } from '../../lib/runCommand';
import { useState } from 'react';
import { Archive, ArchiveRestore, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { useAuthStore } from '../../stores/useAuthStore';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { useEntityOperations } from '../../hooks/useEntityOperations';
import { isArchivedParty } from '../../lib/contacts';
import { deleteWithUndo } from '../../lib/undoableDelete';
import { changeWithUndo } from '../../lib/undoableChange';
import type { Customer, Vendor } from '../../types';
import type { PartySide } from './PartyModal';
import { contactsWords } from '../../locales/areas/contacts';
import { useArea } from '../../locales/useArea';

/**
 * Archive, restore or delete a customer or vendor right in the list (I-22). Delete asks the server
 * first, which refuses when anything refers to the contact (invoices, payments, schedules…) and says
 * what; then "Archive" keeps it on those records and out of the list. Otherwise the contact leaves the
 * list with an Undo for a few seconds before it is really deleted (BO-08).
 */
export default function PartyRowActions({ side, party }: { side: PartySide; party: Customer | Vendor }) {
  const t = useArea(contactsWords);
  const workspaceId = useAuthStore(s => s.currentWorkspaceId);
  const { updateEntity } = useEntityOperations();
  const [busy, setBusy] = useState(false);
  const path = side === 'customer' ? 'customers' : 'vendors';
  const archived = isArchivedParty(party);

  const [changing, setChanging] = useState(false);
  /** EU-B5: archive or restore at once, then "Done · Undo"; a second click while it saves does nothing. */
  const setArchived = async (on: boolean) => {
    if (changing) return false;
    setChanging(true);
    try {
      return await changeWithUndo({
        done: t(on ? 'partyRowActions.archivedNamed' : 'partyRowActions.restoredNamed', { name: party.name }),
        undone: t('partyRowActions.backAsWas', { name: party.name }),
        before: party.status ?? 'active', after: on ? 'inactive' : 'active',
        save: status => updateEntity(path, party.id, { status }),
      });
    } finally { setChanging(false); }
  };

  const remove = async () => {
    if (!workspaceId) return;
    setBusy(true);
    const url = `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/contacts/${side}/${encodeURIComponent(party.id)}`;
    const send = async (check: boolean) => {
      await runCommand({ path: check ? `${url}?check=1` : url, method: 'DELETE' });
    };
    try {
      // ask first, so a contact in use is never hidden and then brought back
      await send(true);
      const list = side === 'customer' ? 'customers' : 'vendors';
      const keep = useLedgerStore.getState()[list] as Array<Customer | Vendor>;
      const at = keep.findIndex(p => p.id === party.id);
      deleteWithUndo({
        key: `${path}/${party.id}`,
        label: t(side === 'customer' ? 'partyRowActions.customerNamed' : 'partyRowActions.vendorNamed', { name: party.name }),
        hide: () => useLedgerStore.setState(s => ({ [list]: (s[list] as Array<Customer | Vendor>).filter(p => p.id !== party.id) })),
        restore: () => useLedgerStore.setState(s => {
          const rows = (s[list] as Array<Customer | Vendor>).filter(p => p.id !== party.id);
          rows.splice(at < 0 ? rows.length : Math.min(at, rows.length), 0, party);
          return { [list]: rows };
        }),
        commit: () => send(false),
      });
    } catch (err) {
      const status = (err as { status?: number }).status;
      if (status === 409) toast.error((err as Error).message, archived ? undefined : { action: { label: t('partyRowActions.archive'), onClick: () => { void setArchived(true); } } });
      else toast.error((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  // A-233: a 44 px tap target at 390 px — the icon is 16 px, the box around it is the target.
  const button = 'inline-flex items-center justify-center min-h-11 min-w-11 p-1.5 rounded-lg text-[var(--muted)] hover:text-[var(--text)] hover:bg-[var(--ink)] disabled:opacity-50';
  return (
    <span className="inline-flex items-center gap-1" onClick={e => e.stopPropagation()} role="presentation">
      <button type="button" className={button} disabled={changing} onClick={() => { void setArchived(!archived); }}
        aria-label={t(archived ? 'partyRowActions.restoreNamed' : 'partyRowActions.archiveNamed', { name: party.name })} title={archived ? t('partyRowActions.restoreShowListsAgain') : t('partyRowActions.archiveHideFromListsRecords')}>
        {archived ? <ArchiveRestore aria-hidden="true" className="w-4 h-4" /> : <Archive aria-hidden="true" className="w-4 h-4" />}
      </button>
      <button type="button" className={`${button} hover:text-[var(--neg)]`} disabled={busy} onClick={remove}
        aria-label={t('partyRowActions.delete', { name: party.name })} title={t('partyRowActions.deleteOnlyWhenNothingRefers')}>
        <Trash2 aria-hidden="true" className="w-4 h-4" />
      </button>
    </span>
  );
}

/** "Show archived (3)" above a contact list; nothing when none are archived. */
export function ShowArchivedToggle({ count, on, onChange, noun: side }: { count: number; on: boolean; onChange: (on: boolean) => void; noun: 'customer' | 'vendor' }) {
  const t = useArea(contactsWords);
  if (count === 0) return null;
  return (
    <button type="button" aria-pressed={on} onClick={() => onChange(!on)}
      className="option-state mx-4 mt-3 inline-flex items-center gap-1.5 px-3 py-1 rounded-full border border-[var(--line)] text-xs font-semibold text-[var(--muted)] hover:text-[var(--text)]">
      <Archive aria-hidden="true" className="w-3.5 h-3.5" /> {on ? side === 'customer' ? t('partyRowActions.hideArchivedCustomers') : t('partyRowActions.hideArchivedVendors') : side === 'customer' ? t('partyRowActions.showArchivedCustomers', { count }) : t('partyRowActions.showArchivedVendors', { count })}
    </button>
  );
}

/** The small "Archived" mark next to an archived contact's name. */
export function ArchivedBadge({ party }: { party: { status?: string } }) {
  const t = useArea(contactsWords);
  return isArchivedParty(party)
    ? <span className="ml-2 px-2 py-0.5 rounded-full text-xs font-bold uppercase tracking-wider bg-[var(--ink)] text-[var(--muted)] border border-[var(--line)]">{t('partyRowActions.archived')}</span>
    : null;
}

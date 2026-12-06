import { useListText } from '../../lib/i18n/useListText';
import { useEffect, useState } from 'react';
import { useAuthStore } from '../../stores/useAuthStore';
import {
  listColumnCss,
  listColumnKey,
  readListHidden,
  saveListHidden,
  toggleListColumn,
} from '../../lib/listColumns';

interface Props {
  /** Stable DOM scope, matching `data-list-columns` on the list's scroll wrapper. */
  scope: string;
  label: string;
  /** Stable grid/schema identity, independent of a translated label or reporting day. */
  preferenceId?: string;
  /** One name per rendered column, including Selection and Actions. */
  columns: string[];
  /**
   * Indexes the reader may not hide, because the list stops working without them. The first and last
   * columns are always locked (selection and actions); a list whose rows are named by a row header adds
   * that column here, since hiding it would leave every row without its name and, on a report, without
   * the only button that opens the record.
   */
  lockedColumns?: number[];
  /**
   * Told the hidden column indexes on mount and after every change, so the list's "Export CSV" can
   * leave out the columns the reader hid (J-15). Presentation only: nothing is stored by it.
   */
  onHiddenChange?: (hidden: number[]) => void;
}

/**
 * The C-29 column chooser on the main document lists. The component adds only controls and CSS;
 * it never clones, reorders or changes a row, and printing always shows every column.
 */
export default function ListColumnChooser(props: Props) {
  const user = useAuthStore(store => store.user?.uid || 'guest');
  const workspace = useAuthStore(store => store.currentWorkspaceId || 'none');
  const key = listColumnKey(user, workspace, props.preferenceId ?? props.label);
  return <ScopedChooser key={`${key}:${props.columns.length}`} {...props} storageKey={key} />;
}

function ScopedChooser({ scope, label, columns, storageKey, lockedColumns, onHiddenChange }: Props & { storageKey: string }) {
  // a locked column is never hidden, even if an older saved choice hid it
  const listText = useListText();
  const [hidden, setHidden] = useState(() => readListHidden(storageKey, columns.length).filter(index => !lockedColumns?.includes(index)));
  const [storageWarning, setStorageWarning] = useState(false);
  useEffect(() => { onHiddenChange?.(hidden); }, [hidden, onHiddenChange]);

  function change(index: number) {
    const next = toggleListColumn(hidden, index, columns.length);
    setHidden(next);
    setStorageWarning(!saveListHidden(storageKey, next));
  }

  function showAll() {
    setHidden([]);
    setStorageWarning(!saveListHidden(storageKey, []));
  }

  return (
    <>
      <style>{listColumnCss(scope, hidden)}</style>
      <details data-print-hide className="px-3 py-1 text-sm open:m-2 open:rounded open:border open:bg-[var(--surface)] open:p-2">
        <summary className="min-h-11 md:min-h-7 inline-flex items-center cursor-pointer text-xs text-[var(--muted)] hover:text-[var(--text)]">
          {hidden.length ? listText('Columns ({count} hidden)', { count: hidden.length }) : listText('Columns')}
        </summary>
        <p className="mb-2 text-xs text-[var(--muted)]">
          Hide columns to fit {label.toLowerCase()} on this screen. Your choice is saved for this
          workspace on this device. Selection and actions stay visible; print includes every column.
        </p>
        <fieldset className="flex flex-wrap gap-3">
          <legend className="sr-only">{listText('Columns to show in {label}', { label })}</legend>
          {columns.map((name, index) => {
            const locked = index === 0 || index === columns.length - 1 || Boolean(lockedColumns?.includes(index));
            const descriptionId = `${scope}-column-${index}`;
            return (
              <div key={name} className="flex min-h-11 items-center gap-1">
                <input type="checkbox" checked={!hidden.includes(index)} disabled={locked}
                  onChange={() => change(index)} aria-label={listText('Column {number} visibility', { number: index + 1 })}
                  aria-describedby={descriptionId} />
                <span id={descriptionId}><bdi dir="auto">{listText('{name} column', { name })}</bdi></span>
              </div>
            );
          })}
        </fieldset>
        <button type="button" onClick={showAll}
          className="mt-2 min-h-11 rounded border px-3" disabled={hidden.length === 0}>{listText('Show all columns')}</button>
        {storageWarning && <p role="status" className="mt-2 text-xs">Browser storage is unavailable. This choice lasts until the screen reloads.</p>}
      </details>
    </>
  );
}

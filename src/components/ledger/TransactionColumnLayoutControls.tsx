import { columnLabel, type ColumnId } from '../../lib/columnLayout';
import type { ColumnLayout } from '../../lib/columnLayout';
import { ledgerWords } from '../../locales/areas/ledger';
import { useArea } from '../../locales/useArea';

export function TransactionColumnLayoutControls({ layout, setWidth, move, reset }: { layout: ColumnLayout; setWidth: (id: string, width: number) => void; move: (id: string, direction: -1 | 1) => void; reset: () => void }) {
  const t = useArea(ledgerWords);
  return <section aria-label={t('transactionColumnLayoutControls.columnWidthsOrder')} className="mt-3 border-t border-[var(--line)] pt-3">
    <h2 className="text-sm font-semibold">{t('transactionColumnLayoutControls.widthsOrder')}</h2>
    <p className="text-xs text-[var(--muted)] mb-2">{t('transactionColumnLayoutControls.savedYouDeviceAppliesDesktop')}</p>
    {layout.order.filter(id => id !== 'select').map(id => {
      const label = layout.own?.find(field => field.id === id)?.label ?? columnLabel(id as ColumnId);
      const position = layout.order.indexOf(id);
      return <div key={id} className="flex flex-wrap items-center gap-2 py-1">
        <label className="flex flex-1 items-center gap-2 text-xs">{t('transactionColumnLayoutControls.width', { label })}
          <input type="number" aria-label={t('transactionColumnLayoutControls.widthPixels', { label })} min={64} max={600} step={8} key={`${id}:${layout.widths[id] ?? 'auto'}`} defaultValue={layout.widths[id] ?? ''} placeholder={t('transactionColumnLayoutControls.auto')} onBlur={event => setWidth(id, event.target.value ? Number(event.target.value) : Number.NaN)} onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur(); }} className="input-field min-h-11 w-20 rounded-lg border border-[var(--line)] bg-[var(--surface)] px-2" />
        </label>
        {id !== 'actions' && <><button type="button" aria-label={t('transactionColumnLayoutControls.moveLeft', { label })} disabled={position <= 1} onClick={() => move(id, -1)} className="min-h-11 min-w-11 rounded-lg border border-[var(--line)] disabled:opacity-40">←</button><button type="button" aria-label={t('transactionColumnLayoutControls.moveRight', { label })} disabled={position >= layout.order.length - 2} onClick={() => move(id, 1)} className="min-h-11 min-w-11 rounded-lg border border-[var(--line)] disabled:opacity-40">→</button></>}
      </div>;
    })}
    <button type="button" onClick={reset} className="min-h-11 text-sm underline">{t('transactionColumnLayoutControls.resetWidthsOrder')}</button>
  </section>;
}

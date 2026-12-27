import { useId } from 'react';
import type { ChartAccount } from '../../../types';
import { stockFieldClass as fieldClass, stockLabelClass as labelClass } from './stockStyles';
import { inventoryWords } from '../../../locales/areas/inventory';
import { useArea } from '../../../locales/useArea';

const accountLabel = (a: ChartAccount) => `${a.code ? `${a.code} - ` : ''}${a.name}`;

interface StockAccountFieldsProps {
  inventoryChoices: ChartAccount[];
  offsetChoices: ChartAccount[];
  inventoryAccountId: string;
  offsetAccountId: string;
  onInventoryChange: (id: string) => void;
  onOffsetChange: (id: string) => void;
  offsetLabel: string;
  /** the note's label and whether it is required (a revaluation needs a reason) */
  noteLabel?: string;
  noteRequired?: boolean;
  date: string;
  onDateChange: (date: string) => void;
  note: string;
  onNoteChange: (note: string) => void;
}

/** The accounts, date and note shared by the stock adjustment and stock count dialogs. */
export function StockAccountFields(props: StockAccountFieldsProps) {
  const t = useArea(inventoryWords);
  const id = useId();
  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
      <div>
        <label htmlFor={`${id}-inv`} className={labelClass}>{t('stockAccountFields.inventoryAccount')}</label>
        <select id={`${id}-inv`} value={props.inventoryAccountId} onChange={e => props.onInventoryChange(e.target.value)} className={['input-field', fieldClass].filter(Boolean).join(' ')}>
          {!props.inventoryAccountId && <option value="">{t('stockAccountFields.noInventoryAccount')}</option>}
          {props.inventoryChoices.map(a => <option key={a.id} value={a.id}>{accountLabel(a)}</option>)}
        </select>
      </div>
      <div>
        <label htmlFor={`${id}-off`} className={labelClass}>{props.offsetLabel}</label>
        <select id={`${id}-off`} value={props.offsetAccountId} onChange={e => props.onOffsetChange(e.target.value)} className={['input-field', fieldClass].filter(Boolean).join(' ')}>
          {!props.offsetAccountId && <option value="">{t('stockAccountFields.chooseAccount')}</option>}
          {props.offsetChoices.map(a => <option key={a.id} value={a.id}>{accountLabel(a)}</option>)}
        </select>
      </div>
      <div>
        <label htmlFor={`${id}-date`} className={labelClass}>{t('stockAccountFields.date')}</label>
        <input id={`${id}-date`} type="date" required value={props.date} onChange={e => props.onDateChange(e.target.value)} className={['input-field', fieldClass].filter(Boolean).join(' ')} />
      </div>
      <div>
        <label htmlFor={`${id}-note`} className={labelClass}>{props.noteLabel || t('stockAccountFields.noteOptional')}</label>
        <input id={`${id}-note`} type="text" maxLength={200} required={props.noteRequired} value={props.note} onChange={e => props.onNoteChange(e.target.value)} className={['input-field', fieldClass].filter(Boolean).join(' ')} />
      </div>
    </div>
  );
}

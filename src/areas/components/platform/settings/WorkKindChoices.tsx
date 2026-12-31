import { useArea } from '../../../locales/useArea';
import { connectAppWords } from '../../../locales/areas/connect-app';
import { PARTNER_WORK_KINDS, type PartnerWorkKind } from '../../../lib/agentPartnerContract';

/** #1470 E12: the kinds of work a connected app may prepare. All of them are ticked at the start; the last one stays ticked. */
export default function WorkKindChoices({ value, onChange, disabled }: { value: PartnerWorkKind[]; onChange: (next: PartnerWorkKind[]) => void; disabled?: boolean }) {
  const t = useArea(connectAppWords);
  return (
    <fieldset className="ms-8 space-y-1">
      <legend className="text-sm font-semibold">{t('work')}</legend>
      {PARTNER_WORK_KINDS.map(kind => {
        const checked = value.includes(kind);
        return (
          <label key={kind} className="flex min-h-11 items-center gap-3 text-sm">
            <input type="checkbox" checked={checked} disabled={disabled || (checked && value.length === 1)} className="h-5 w-5 shrink-0"
              onChange={() => onChange(PARTNER_WORK_KINDS.filter(row => (row === kind ? !checked : value.includes(row))))} />
            <span>{t(`work.${kind}`)}</span>
          </label>
        );
      })}
    </fieldset>
  );
}

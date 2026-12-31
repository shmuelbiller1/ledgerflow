import { fieldValueProblem, type CustomFieldDef, type CustomFieldEntity } from '../../lib/customFields';
import { uiWords } from '../../locales/areas/ui';
import { useArea } from '../../locales/useArea';

/** Inputs for owner-defined custom fields on invoice, bill and journal forms. Values remain in metadata.customFields. */
export default function CustomFieldInputs({ definitions, entityType, values, onChange, disabled = false }: {
  definitions: CustomFieldDef[];
  entityType: CustomFieldEntity;
  values: Record<string, unknown>;
  onChange: (next: Record<string, unknown>) => void;
  disabled?: boolean;
}) {
  const t = useArea(uiWords); 
  const fields = definitions.filter(def => def.entityType === entityType);
  if (!fields.length) return null;
  return <fieldset className="space-y-2 rounded border border-[var(--line)] p-3" data-testid={`custom-fields-${entityType}`}>
    <legend className="px-1 text-sm font-medium">{t('customFieldInputs.additionalFields')}</legend>
    {fields.map(def => {
      const value = values[def.key] === undefined || values[def.key] === null ? '' : String(values[def.key]);
      const problem = fieldValueProblem(def, value);
      const inputClass = 'min-h-10 w-full rounded border border-[var(--line)] bg-[var(--surface)] px-2';
      return <label key={def.id} className="block text-xs" data-testid={`custom-field-${entityType}-${def.key}`}>
        {def.label}{def.required ? ' *' : ''}
        {def.type === 'choice' ? <select className={['input-field', inputClass].filter(Boolean).join(' ')} disabled={disabled} value={value} onChange={event => onChange({ ...values, [def.key]: event.target.value || undefined })}><option value="">{t('customFieldInputs.choose')}</option>{(def.choices || []).map(choice => <option key={choice} value={choice}>{choice}</option>)}</select> :
          <input className={['input-field', inputClass].filter(Boolean).join(' ')} disabled={disabled} type={def.type === 'number' ? 'number' : def.type === 'date' ? 'date' : 'text'} value={value} maxLength={500} onChange={event => onChange({ ...values, [def.key]: event.target.value || undefined })} />}
        {problem && <span className="text-[var(--warn)]" role="status">{problem}</span>}
      </label>;
    })}
  </fieldset>;
}

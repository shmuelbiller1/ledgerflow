import React, { useState } from 'react';
import { settingsRulesWords } from '../../../locales/areas/settings-rules';
import { useArea } from '../../../locales/useArea';

/** The other names of one label value, saved when the field is left or Enter is pressed. */
export function EditableNodeAliases({
  initialValue,
  onCommit
}: {
  initialValue: string;
  onCommit: (newVal: string) => void;
}) {
  const t = useArea(settingsRulesWords);
  const [val, setVal] = useState(initialValue);
  const [prevInitial, setPrevInitial] = useState(initialValue);

  if (initialValue !== prevInitial) {
    setPrevInitial(initialValue);
    setVal(initialValue);
  }

  return (
    <input aria-label={t('dimensionsSettings.valueAliases')}
      type="text"
      value={val}
      onChange={e => setVal(e.target.value)}
      onBlur={() => {
        if (val !== initialValue) {
          onCommit(val);
        }
      }}
      onKeyDown={e => {
        if (e.key === 'Enter') {
          (e.target as HTMLInputElement).blur();
        }
      }}
      placeholder={t('dimensionsSettings.eGAlias1Alias')}
      className="input-field w-full bg-[var(--surface)] border border-[var(--line)] focus:border-[var(--focus)] rounded-lg px-2.5 py-1 text-xs text-[var(--muted)] outline-none"
    />
  );
}

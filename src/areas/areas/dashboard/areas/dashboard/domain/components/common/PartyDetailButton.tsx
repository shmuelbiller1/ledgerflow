import React from 'react';
import { contactsWords } from '../../locales/areas/contacts';
import { useArea } from '../../locales/useArea';

/** A native row opener, separate from the party's inline-editable name. */
export function PartyDetailButton({ id, side, name, onOpen }: {
  id: string;
  side: 'customer' | 'vendor';
  name: string;
  onOpen: () => void;
}) {
  const t = useArea(contactsWords);
  return (
    <button type="button" id={id} aria-label={t('partyDetailButton.view', { side, name })}
      onClick={event => { event.stopPropagation(); onOpen(); }}
      className="min-h-11 min-w-11 text-sm text-[var(--text)] underline rounded text-left">
      {t('partyDetailButton.viewDetails')}
    </button>
  );
}

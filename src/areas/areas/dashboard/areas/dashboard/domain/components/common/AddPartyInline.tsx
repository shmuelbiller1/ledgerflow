import React from 'react';
import InlineAdd from '../ui/InlineAdd';
import { matchPartyByName } from '../../lib/contacts';
import { useEntityOperations } from '../../hooks/useEntityOperations';
import { useLedgerStore } from '../../stores/useLedgerStore';

/**
 * A customer or vendor who is not in a form's list yet, added by name without leaving the form: a first bill or estimate
 * must not need a trip to another page. A name already in the books picks that party instead of making a second one.
 */
export default function AddPartyInline({ collection, label, placeholder, added, several, onPick }: {
  collection: 'customers' | 'vendors';
  label: string;
  placeholder: string;
  added: (name: string) => string;
  /** said when several parties differ from the typed name only by capitals or spaces */
  several: (name: string) => string;
  onPick: (party: { id: string; name: string }) => void;
}) {
  const { addEntity } = useEntityOperations();
  return (
    <InlineAdd label={label} placeholder={placeholder} onAdd={async name => {
      const { party, ambiguous } = matchPartyByName<{ id: string; name?: string; status?: string }>(useLedgerStore.getState()[collection], name);
      if (ambiguous) throw new Error(several(name));
      if (party) return onPick({ id: party.id, name: party.name || name });
      const created = await addEntity(collection, { name, status: 'active' }, added(name));
      // the save has already said why it failed; the name stays in the box
      if (!created) throw new Error();
      onPick({ id: created.id, name });
    }} />
  );
}

import React, { useState } from 'react';
import { toast } from 'sonner';
import { useEntityOperations } from '../../hooks/useEntityOperations';
import { hasRoleAtLeast, useCurrentRole } from '../../hooks/useCurrentRole';
import { currencyDefaultText } from '../../locales/areas/currency-default';
import { useArea } from '../../locales/useArea';
import { setLabelCurrencyInline } from '../../lib/labelTreeActions';
import { usePersonalCurrency } from '../../lib/personalCurrency';
import type { StartingCurrency } from '../../lib/currencyDefaults';
import type { DimensionNode } from '../../types';

/** Where a default can be kept: this document's contact, a label value on its lines, or the person. */
interface Place { id: string; name: string | null; save: (currency: string) => Promise<boolean> }

const quiet = 'btn-quiet min-h-9 px-2 text-xs';

/**
 * One quiet line under a form's currency field: whose default it is, and changing that default right there. It
 * shows nothing while the form is in the company's own currency and nobody set another default.
 */
export default function CurrencyDefaultNote({ current, home, start, party, labels }: {
  current: string;
  home: string;
  start: StartingCurrency;
  party?: { id: string; name: string; collection: 'customers' | 'vendors' } | null;
  labels: DimensionNode[];
}) {
  const t = useArea(currencyDefaultText);
  const { updateEntity } = useEntityOperations();
  const canWrite = hasRoleAtLeast(useCurrentRole(), 'bookkeeper');
  const mine = usePersonalCurrency();
  const [choosing, setChoosing] = useState(false);
  const [busy, setBusy] = useState(false);

  const partyPlace: Place[] = canWrite && party
    ? [{ id: `party:${party.id}`, name: party.name, save: async currency => Boolean(await updateEntity(party.collection, party.id, { currency })) }] : [];
  const labelPlace = (node: DimensionNode): Place => ({
    id: `label:${node.dimensionId}:${node.id}`, name: node.description,
    save: async currency => { await setLabelCurrencyInline(node.dimensionId, node.id, currency || null); return true; },
  });
  const me: Place = { id: 'me', name: null, save: async currency => mine.save(currency) };
  const places = [...partyPlace, ...(canWrite ? labels.map(labelPlace) : []), me];
  // the place the default in force came from, so it can be removed where it shows
  const source = start.from === 'person' ? me
    : start.from === 'party' ? partyPlace[0]
      : start.from === 'label' && canWrite && start.node ? labelPlace(start.node) : undefined;

  const save = async (place: Place, currency: string) => {
    setBusy(true);
    try {
      if (!await place.save(currency)) { toast.error(t('notSaved')); return; }
      const values = { currency, name: place.name ?? '' };
      if (place.name === null) toast.success(t(currency ? 'savedMe' : 'removedMe', values));
      else toast.success(t(currency ? 'savedFor' : 'removedFor', values));
      setChoosing(false);
    } catch (err) {
      toast.error(err instanceof Error && err.message ? err.message : t('notSaved'));
    } finally {
      setBusy(false);
    }
  };

  if (current === start.currency) {
    if (start.from === 'company') return null;
    return (
      <div className="flex min-h-9 flex-wrap items-center gap-2 text-xs text-[var(--muted)]">
        <span>{start.from === 'person' ? t('isMyDefault') : t('isDefaultFor', { name: start.name ?? '' })}</span>
        {source && <button type="button" disabled={busy} className={quiet} onClick={() => void save(source, '')}>{t('remove')}</button>}
      </div>
    );
  }
  // back to the company's own currency with no default in force: nothing to say
  if (current === home && start.from === 'company') return null;
  return (
    <div className="flex min-h-9 flex-wrap items-center gap-2 text-xs text-[var(--muted)]">
      {choosing ? (
        <div role="group" aria-label={t('chooseWho', { currency: current })} className="flex flex-wrap items-center gap-2">
          <span>{t('chooseWho', { currency: current })}</span>
          {places.map(place => (
            <button key={place.id} type="button" disabled={busy} className="btn-tonal min-h-9 px-3 text-xs" onClick={() => void save(place, current)}>
              <bdi>{place.name ?? t('me')}</bdi>
            </button>
          ))}
          <button type="button" disabled={busy} className={quiet} onClick={() => setChoosing(false)}>{t('cancel')}</button>
        </div>
      ) : (
        <>
          {start.from === 'person' && <span>{t('usuallyMine', { currency: start.currency })}</span>}
          {(start.from === 'party' || start.from === 'label') && <span>{t('usually', { currency: start.currency, name: start.name ?? '' })}</span>}
          {/* on its own, the words line up with the field above */}
          <button type="button" className={`${quiet} ${start.from === 'company' ? '-ms-2' : ''}`} onClick={() => setChoosing(true)}>{t('make', { currency: current })}</button>
        </>
      )}
    </div>
  );
}

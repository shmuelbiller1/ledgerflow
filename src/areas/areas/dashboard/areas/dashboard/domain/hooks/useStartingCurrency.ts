import { useState } from 'react';
import { useLedgerStore } from '../stores/useLedgerStore';
import { usePersonalCurrency } from '../lib/personalCurrency';
import { currencyCode, labelValuesOnLines, startingCurrency, type StartingCurrency } from '../lib/currencyDefaults';
import type { KeptAmounts, KnownRate } from '../lib/documentCurrencyChange';
import type { DimensionNode } from '../types';

type Party = { id: string; name?: string; currency?: string };

interface Options {
  isOpen: boolean;
  /** a new document whose currency the caller did not give */
  isNew: boolean;
  party?: Party | null;
  lines: ReadonlyArray<{ dimensions?: Record<string, string> }>;
  home: string;
  current: string;
  /** no amount of any kind is on the form, nor about to be filled in by the caller */
  untouched: boolean;
  /** the currency and rate the document was saved with, so going back to it brings its rate back */
  saved?: { currency: string } & KnownRate;
  /**
   * Puts the form in a currency, with its rate when one is known (also called while rendering, like the forms' other
   * fill-ins). `kept` is what the last change returned: the amounts as they were typed (documentCurrencyChange.ts).
   */
  onChange: (currency: string, known: KnownRate | undefined, kept: KeptAmounts) => KeptAmounts;
}

interface Starting {
  start: StartingCurrency;
  labels: DimensionNode[];
  /** the person chose this currency themselves: defaults stop filling it in */
  pick: (currency: string) => void;
  /** the form takes the currency of what was just copied into it (the last invoice, a template) */
  follow: (currency: string) => void;
  /** the contact changed: a new document follows the contact's own currency, unless the person chose one */
  partyChanged: (party: Party | undefined) => void;
  /** keeps a rate typed for the current currency, so going to another one and back does not lose it; undefined forgets it */
  rememberRate: (known: KnownRate | undefined) => void;
  /** an unsaved form was taken back: whether its currency was chosen by the person, and the rate it had */
  restored: (currency: string, picked: boolean, known: KnownRate | undefined) => void;
  picked: boolean;
}

/**
 * Starts a new document in the default currency (currencyDefaults.ts) and keeps following it while the form is
 * still empty: choosing a label with its own default changes it. A label or personal default stops as soon as the
 * person picks a currency or an amount is on the form.
 */
export function useStartingCurrency({ isOpen, isNew, party, lines, home, current, untouched, saved, onChange }: Options): Starting {
  const nodes = useLedgerStore(s => s.dimensionNodes) || [];
  const { currency: personal } = usePersonalCurrency();
  const [picked, setPicked] = useState(false);
  const [rates, setRates] = useState<Partial<Record<string, KnownRate>>>({});
  const [kept, setKept] = useState<KeptAmounts>({});
  // the last currency filled in here, and whether it was the contact's; another foreign one was put there on purpose
  const [filled, setFilled] = useState({ currency: current, byParty: false });
  // some forms stay mounted between documents: a choice made on the last one is not a choice for this one
  const [wasOpen, setWasOpen] = useState(isOpen);
  if (isOpen !== wasOpen) {
    setWasOpen(isOpen); setPicked(false); setRates({}); setKept({}); setFilled({ currency: current, byParty: false });
  }
  const rateOf = (currency: string) => rates[currency] ?? (saved?.currency === currency ? saved : undefined);
  const change = (currency: string) => { if (currency !== current) setKept(onChange(currency, rateOf(currency), kept)); };
  const fill = (currency: string, byParty: boolean) => { setFilled({ currency, byParty }); change(currency); };

  const start = startingCurrency({ party, lines, nodes, personal, home });
  if (isOpen && isOpen === wasOpen && isNew && !picked && untouched && start.currency !== current && (current === home || current === filled.currency)) {
    fill(start.currency, start.from === 'party');
  }
  return {
    start,
    labels: labelValuesOnLines(lines, nodes),
    picked,
    pick: currency => { setPicked(true); change(currency); },
    follow: currency => fill(currency, false),
    partyChanged: next => {
      if (!isNew || picked) return;
      const own = currencyCode(next?.currency);
      if (own) fill(own, true);
      // the last contact's currency goes with that contact; anything else on a form with amounts stays
      else if (untouched || filled.byParty) fill(startingCurrency({ party: next, lines, nodes, personal, home }).currency, false);
    },
    rememberRate: known => setRates(all => ({ ...all, [current]: known })),
    restored: (currency, wasPicked, known) => {
      setPicked(wasPicked); setKept({}); setFilled({ currency, byParty: false }); setRates(known ? { [currency]: known } : {});
    },
  };
}

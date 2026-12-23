import { useState } from 'react';
import { useLedgerStore } from '../stores/useLedgerStore';
import { usePersonalCurrency } from '../lib/personalCurrency';
import { labelValuesOnLines, startingCurrency, type StartingCurrency } from '../lib/currencyDefaults';
import type { DimensionNode } from '../types';

type Party = { id: string; name?: string; currency?: string };

/**
 * Starts a new document in the default currency (currencyDefaults.ts) and keeps following it while the form is
 * still empty: choosing a label with its own default changes it. It stops as soon as the person picks a currency
 * or types an amount, so typed money never changes its meaning.
 */
export function useStartingCurrency({ isOpen, isNew, party, lines, home, current, untouched, onStart }: {
  isOpen: boolean;
  /** a new document whose currency the caller did not give */
  isNew: boolean;
  party?: Party | null;
  lines: ReadonlyArray<{ dimensions?: Record<string, string> }>;
  home: string;
  current: string;
  /** no amount has been typed yet */
  untouched: boolean;
  /** changes the form's currency (called while rendering, like the forms' other fill-ins) */
  onStart: (currency: string) => void;
}): {
  start: StartingCurrency;
  labels: DimensionNode[];
  /** call when the person chooses a currency themselves */
  markPicked: () => void;
  /** keeps a rate the person typed for a currency, so going to another currency and back does not lose it */
  rememberRate: (currency: string, rate: number) => void;
  /** that rate; undefined when they typed none, since another currency's rate says nothing about this one */
  typedRate: (currency: string) => number | undefined;
  /** the currency a new document for this contact starts in */
  forParty: (party: Party) => string;
} {
  const nodes = useLedgerStore(s => s.dimensionNodes) || [];
  const { currency: personal } = usePersonalCurrency();
  const [picked, setPicked] = useState(false);
  // some forms stay mounted between documents: a choice made on the last one is not a choice for this one
  const [wasOpen, setWasOpen] = useState(isOpen);
  const [typedRates, setTypedRates] = useState<Partial<Record<string, number>>>({});
  if (isOpen !== wasOpen) { setWasOpen(isOpen); setPicked(false); setTypedRates({}); }
  // the last currency this hook filled in; another foreign one on the form was put there on purpose
  const [filled, setFilled] = useState(home);
  const start = startingCurrency({ party, lines, nodes, personal, home });
  if (isOpen && isNew && !picked && untouched && start.currency !== current && (current === home || current === filled)) {
    setFilled(start.currency);
    onStart(start.currency);
  }
  return {
    start,
    labels: labelValuesOnLines(lines, nodes),
    markPicked: () => setPicked(true),
    rememberRate: (currency, rate) => setTypedRates(rates => ({ ...rates, [currency]: rate })),
    typedRate: currency => typedRates[currency],
    forParty: next => startingCurrency({ party: next, lines, nodes, personal, home }).currency,
  };
}

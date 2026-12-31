import { LinkedRecordBoundary } from '../common/LinkedRecordPage';
import { useUIStore } from '../../stores/useUIStore';
import React, { useEffect, useState } from 'react';
import Ledger from './Ledger';
import OwnerLens from './OwnerLens';
import { Briefcase, Calculator } from 'lucide-react';
import { ledgerWords } from '../../locales/areas/ledger';
import { useArea } from '../../locales/useArea';

function TwoLensesLedger() {
  const t = useArea(ledgerWords);
  const [lens, setLens] = useState<'owner' | 'accountant'>(() =>
    (useUIStore.getState().newRecord === 'journalEntry' || useUIStore.getState().focusRecord?.type === 'account') ? 'accountant' : 'owner',
  );
  // Manual entries live in the accountant view, including requests while this page is open.
  useEffect(() => useUIStore.subscribe((state, previous) => {
    if (state.newRecord === 'journalEntry' || (state.focusRecord?.type === 'account' && state.focusRecord !== previous.focusRecord)) setLens('accountant');
  }), []);

  return (
    <div className="space-y-4">
      <div className="flex justify-end mb-4">
        <div className="bg-[var(--panel)] p-1 rounded-xl inline-flex shadow-sm border border-[var(--line)]">
          <button
            onClick={() => setLens('owner')}
            className={`px-4 py-2 text-xs font-bold rounded-lg flex items-center transition-all cursor-pointer ${
              lens === 'owner' ? 'bg-gradient-to-r from-[var(--brass)] via-[var(--brass-hover)] to-[var(--brass)] text-[var(--on-brass)] font-bold shadow-sm' : 'text-[var(--muted)] hover:text-[var(--text)]'
            }`}
          >
            <Briefcase className="w-4 h-4 mr-1.5" /> {t('twoLensesLedger.ownerLens')}
          </button>
          <button
            onClick={() => setLens('accountant')}
            className={`px-4 py-2 text-xs font-bold rounded-lg flex items-center transition-all cursor-pointer ${
              lens === 'accountant' ? 'bg-gradient-to-r from-[var(--brass)] via-[var(--brass-hover)] to-[var(--brass)] text-[var(--on-brass)] font-bold shadow-sm' : 'text-[var(--muted)] hover:text-[var(--text)]'
            }`}
          >
            <Calculator className="w-4 h-4 mr-1.5" /> {t('twoLensesLedger.accountantLens')}
          </button>
        </div>
      </div>

      {lens === 'owner' ? <OwnerLens /> : <Ledger />}
    </div>
  );
}

export default function TwoLensesLedgerScreen() {
  return <LinkedRecordBoundary types={['journalEntry']}><TwoLensesLedger /></LinkedRecordBoundary>;
}

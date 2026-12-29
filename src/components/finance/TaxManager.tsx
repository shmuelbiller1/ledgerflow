import { LinkedRecordBoundary } from '../common/LinkedRecordPage';
import { useDialog, useGuardedClose } from '../../hooks/useDialog';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { useAuthStore } from '../../stores/useAuthStore';
import React, { useEffect, useMemo, useRef, useState } from 'react'
import { GroupedRowTable } from '../ui/RowTable';
import { User } from '../../lib/db/auth';
import { ChartAccount, TaxRate } from '../../types';
import { TruthEngine } from '../../modules/integrity/TruthEngine';
import { 
  Receipt, 
  Calculator, 
  Download, 
  Plus,
  Trash2,
  Edit2,
  Activity,
  Layers,
  ShieldCheck,
  Zap
} from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';
import { cn, formatCurrency, workspaceYearMonth } from '../../lib/utils';
import { civilYear } from '../../lib/calendarDate';
import { calculateNetIncome, isEarningsAccount, isPostable, lineAmount } from '../../lib/txFilters';
import AsyncButton from '../ui/AsyncButton';
import InlineEdit from '../ui/InlineEdit';
import { EmptyState } from '../ui/EmptyState';
import { useEntityOperations } from '../../hooks/useEntityOperations';
import { useCurrentRole } from '../../hooks/useCurrentRole';
import { safeConfirm } from '../../lib/utils';
import { effectiveRate, TAX_TREATMENTS } from '../../areas/tax/domain/taxCodes';
import type { TaxComponent, TaxTreatment } from '../../areas/tax/domain/taxCodes';
import { isIncomeAccount } from '../../lib/accountUtils';
import { useServerActivity } from '../../hooks/useServerActivity';
import { sumActivity, type ActivityByMonth } from '../../lib/periodActivity';
import { useScreenDataHealth } from '../../hooks/useScreenDataHealth';
import { ScreenDataNotice } from '../ui/ScreenDataNotice';
import { taxesWords } from '../../locales/areas/taxes';
import { useArea } from '../../locales/useArea';
import { useBookCurrency } from '../../hooks/useBookCurrency';
import { percentOf } from '../../lib/percentBar';

/**
 * L-123 step 3e: the year's income, costs and sales tax from activity per account per month, each account's net: a
 * credit note, a refund or a reversal takes away from the income or the cost it corrects, as on the profit and loss.
 */
function yearFigures(activity: ActivityByMonth, year: number, accounts: ChartAccount[]) {
  const [from, to] = [`${year}-01`, `${year}-12`];
  const ids = (keep: (a: ChartAccount) => boolean) => new Set(accounts.filter(keep).map(a => a.id));
  const income = ids(a => isIncomeAccount(a));
  const expense = ids(a => !isIncomeAccount(a) && isEarningsAccount(a));
  const salesTax = ids(a => a.name.toLowerCase().includes('sales tax'));
  return {
    grossIncome: sumActivity(activity, from, to, id => income.has(id), a => -a.net),
    expenses: sumActivity(activity, from, to, id => expense.has(id), a => a.net),
    salesTaxCollected: sumActivity(activity, from, to, id => salesTax.has(id), a => -a.net),
  };
}

const fieldClass = 'w-full px-4 py-3 bg-[var(--ink)] border border-[var(--line)] rounded-xl text-[var(--text)]';

/**
 * Add or edit a tax. A sales tax (VAT / GST / sales tax) is a tax code: one or more parts
 * (e.g. GST 5% + PST 7%), a part can be charged on top of the others (compound), and a treatment
 * (taxed, zero-rated, exempt, reverse charge, out of scope). `rate` keeps the total as a fraction
 * for older screens.
 */
function TaxRateForm({ initial, onSave, onCancel, onDirtyChange, onSavingChange }: { initial: TaxRate | null; onSave: (data: Partial<TaxRate>) => Promise<void>; onCancel: () => void; onDirtyChange?: (dirty: boolean) => void; onSavingChange?: (saving: boolean) => void }) {
  const words = useArea(taxesWords);
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const initialParts = useMemo<TaxComponent[]>(
    () => (initial?.components?.length ? initial.components : [{ name: initial?.name || 'Tax', rate: Math.round((initial?.rate ?? 0) * 100 * 1000) / 1000 }]),
    [initial],
  );
  const [name, setName] = useState(initial?.name || '');
  const [type, setType] = useState<TaxRate['type']>(initial?.type || 'Sales');
  const [treatment, setTreatment] = useState<TaxTreatment>(initial?.treatment || 'standard');
  const [appliesTo, setAppliesTo] = useState<NonNullable<TaxRate['appliesTo']>>(initial?.appliesTo || 'both');
  const [parts, setParts] = useState<Array<TaxComponent & { key: string }>>(() =>
    initialParts.map(c => ({ ...c, key: crypto.randomUUID() })));
  const setPart = (key: string, patch: Partial<TaxComponent>) => setParts(ps => ps.map(p => (p.key === key ? { ...p, ...patch } : p)));
  const clean = parts.filter(p => p.name.trim() && p.rate >= 0).map(({ key: _key, ...p }) => ({ ...p, name: p.name.trim() }));
  const total = effectiveRate(clean);
  const dirty =
    name !== (initial?.name || '') ||
    type !== (initial?.type || 'Sales') ||
    treatment !== (initial?.treatment || 'standard') ||
    appliesTo !== (initial?.appliesTo || 'both') ||
    JSON.stringify(parts.map(({ key: _key, ...p }) => p)) !== JSON.stringify(initialParts);
  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);

  return (
    <form
      aria-labelledby="tax-rate-form-title"
      className="space-y-4 text-sm"
      onSubmit={async (e) => {
        e.preventDefault();
        if (savingRef.current || !name.trim() || clean.length === 0) return;
        savingRef.current = true;
        setSaving(true);
        onSavingChange?.(true);
        try {
          await onSave(type === 'Sales'
            ? { name: name.trim(), type, treatment, appliesTo, components: clean, rate: Math.round(total * 100000) / 100000 }
            : { name: name.trim(), type, rate: (clean[0]?.rate || 0) / 100 });
        } finally {
          savingRef.current = false;
          setSaving(false);
          onSavingChange?.(false);
        }
      }}
    >
      <div className="grid grid-cols-2 gap-4">
        <div>
          <label htmlFor="tax-name" className="block text-xs font-semibold mb-1">{words('taxManager.name')}</label>
          <input id="tax-name" required value={name} onChange={e => setName(e.target.value)} placeholder={words('taxManager.eGVat20Gst')} className={['input-field', fieldClass].filter(Boolean).join(' ')} />
        </div>
        <div>
          <label htmlFor="tax-type" className="block text-xs font-semibold mb-1">{words('taxManager.kind')}</label>
          <select id="tax-type" value={type} onChange={e => setType(e.target.value as TaxRate['type'])} className={['input-field', fieldClass].filter(Boolean).join(' ')}>
            <option value="Sales">{words('taxManager.salesTaxVatGstInvoices')}</option>
            <option value="Income">{words('taxManager.incomeTaxEstimateOnly')}</option>
            <option value="Payroll">{words('taxManager.payrollTax')}</option>
          </select>
        </div>
      </div>
      {type === 'Sales' && (
        <div className="grid grid-cols-2 gap-4">
          <div>
            <label htmlFor="tax-treatment" className="block text-xs font-semibold mb-1">{words('taxManager.howReported')}</label>
            <select id="tax-treatment" value={treatment} onChange={e => setTreatment(e.target.value as TaxTreatment)} className={['input-field', fieldClass].filter(Boolean).join(' ')}>
              {(Object.keys(TAX_TREATMENTS) as TaxTreatment[]).map(t => <option key={t} value={t}>{TAX_TREATMENTS[t]}</option>)}
            </select>
          </div>
          <div>
            <label htmlFor="tax-applies" className="block text-xs font-semibold mb-1">{words('taxManager.used')}</label>
            <select id="tax-applies" value={appliesTo} onChange={e => setAppliesTo(e.target.value as NonNullable<TaxRate['appliesTo']>)} className={['input-field', fieldClass].filter(Boolean).join(' ')}>
              <option value="both">{words('taxManager.salesPurchases')}</option>
              <option value="sales">{words('taxManager.salesOnly')}</option>
              <option value="purchases">{words('taxManager.purchasesOnly')}</option>
            </select>
          </div>
        </div>
      )}
      <fieldset className="space-y-2">
        <legend className="text-xs font-semibold">{type === 'Sales' ? words('taxManager.partsSingleTaxHasOne') : words('taxManager.rate')}</legend>
        {parts.slice(0, type === 'Sales' ? parts.length : 1).map((p, n) => (
          <div key={p.key} className="flex items-center gap-2">
            {type === 'Sales' && <input aria-label={words('taxManager.partName', { n: n + 1 })} value={p.name} onChange={e => setPart(p.key, { name: e.target.value })} className={`input-field ${fieldClass} flex-1`} />}
            <input aria-label={words('taxManager.partRate', { n: n + 1 })} type="number" step="0.001" min="0" max="100" value={p.rate} onChange={e => setPart(p.key, { rate: Number.parseFloat(e.target.value || '0') })} className={`input-field ${fieldClass} w-28 text-right font-mono`} />
            <span aria-hidden="true">%</span>
            {type === 'Sales' && n > 0 && (
              <label className="flex items-center gap-1 text-xs whitespace-nowrap">
                <input type="checkbox" checked={Boolean(p.compound)} onChange={e => setPart(p.key, { compound: e.target.checked })} /> {words('taxManager.topOthers')}
              </label>
            )}
            {type === 'Sales' && parts.length > 1 && (
              <button type="button" aria-label={words('taxManager.removePart', { n: n + 1 })} onClick={() => setParts(ps => ps.filter(x => x.key !== p.key))} className="p-2 text-[var(--muted)]"><Trash2 size={14} aria-hidden="true" /></button>
            )}
          </div>
        ))}
        {type === 'Sales' && (
          <button type="button" onClick={() => setParts(ps => [...ps, { key: crypto.randomUUID(), name: '', rate: 0 }])} className="text-xs font-semibold inline-flex items-center gap-1">
            <Plus size={12} aria-hidden="true" /> {words('taxManager.addPart')}
          </button>
        )}
        {type === 'Sales' && <p className="text-xs text-[var(--muted)]">{words('taxManager.totalAmountBeforeTax', { total: percentOf(total, 1).toFixed(3).replace(/\.?(?<!0)0+$/, ''), value: treatment !== 'standard' ? ` · ${TAX_TREATMENTS[treatment]}` : '' })}</p>}
      </fieldset>
      <div className="pt-4 flex gap-3 border-t border-[var(--line)]">
        <button type="button" onClick={onCancel} className="flex-1 py-3 border border-[var(--line)] rounded-xl font-semibold">{words('taxManager.cancel')}</button>
        <AsyncButton type="submit" loading={saving} loadingText={words('taxManager.saving')} className="flex-[2] py-3 bg-[var(--brass)] hover:bg-[var(--brass)] hover:opacity-90 text-[var(--ink)] rounded-xl font-bold">{words('taxManager.save')}</AsyncButton>
      </div>
    </form>
  );
}

interface TaxManagerProps {
  user?: User | null;
  workspaceId?: string;
  accounts?: ChartAccount[];
  taxRates?: TaxRate[];
  onAddTaxRate?: (data: Partial<TaxRate>) => Promise<void>;
  onUpdateTaxRate?: (id: string, data: Partial<TaxRate>, openedAs?: TaxRate) => Promise<void>;
  onDeleteTaxRate?: (id: string) => Promise<void>;
}

function TaxManager({
  user: _user,
  workspaceId: _workspaceId = 'default',
  accounts: accountsProp,
  taxRates: taxRatesProp,
  onAddTaxRate: onAddProp,
  onUpdateTaxRate: onUpdateProp,
  onDeleteTaxRate: onDeleteProp
}: TaxManagerProps = {}) {
  const words = useArea(taxesWords);
  const bookCurrency = useBookCurrency();
  const transactions = useLedgerStore(state => state.transactions || []);
  const homeCurrency = useAuthStore(state => state.getCurrentWorkspace()?.currency);
  // A-235: the tax figures read the entries and the tax codes
  const dataHealth = useScreenDataHealth(['transactions', 'taxRates', 'accounts']);
  // The screen is opened from the menu with no props: it reads the workspace's own tax codes and
  // accounts and saves through the normal path (it showed no codes and Add/Edit/Delete did
  // nothing before; L-184)
  const storeAccounts = useLedgerStore(state => state.accounts);
  const storeTaxRates = useLedgerStore(state => state.taxRates);
  const accounts = accountsProp ?? storeAccounts;
  const taxRates = taxRatesProp ?? storeTaxRates;
  const { addEntity, updateEntity, deleteEntity } = useEntityOperations();
  const canEdit = useCurrentRole() !== 'viewer';
  const onAddTaxRate = onAddProp ?? (async (data: Partial<TaxRate>) => { await addEntity('taxRates', data, words('taxManager.taxAdded', { name: String(data.name) })); });
  const onUpdateTaxRate = onUpdateProp ?? (async (id: string, data: Partial<TaxRate>, openedAs?: TaxRate) => { await updateEntity('taxRates', id, openedAs ? { ...data, openedAs } : data, words('taxManager.taxSaved')); });
  const onDeleteTaxRate = onDeleteProp ?? (async (id: string) => {
    const rate = taxRates.find(r => r.id === id);
    if (!safeConfirm(words('taxManager.deleteTaxInvoicesBillsUsed', { name: rate?.name || '' }))) return;
    await deleteEntity('taxRates', id, words('taxManager.taxDeleted'));
  });
  /** A one-part tax's percentage, edited in place (documents already saved keep their tax). */
  const saveRatePercent = (rate: TaxRate, percent: number) => {
    const components = rate.components?.length === 1 ? [{ ...rate.components[0], rate: percent }] : rate.components;
    return onUpdateTaxRate(rate.id, { rate: Math.round(percent * 1000) / 100000, ...(components ? { components } : {}) });
  };
  
  const [selectedYear, setSelectedYear] = useState(workspaceYearMonth().year);
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [taxFormDirty, setTaxFormDirty] = useState(false);
  const [taxFormSaving, setTaxFormSaving] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const guardedCloseTaxModal = useGuardedClose(
    isModalOpen && taxFormDirty,
    words('taxManager.taxRate'),
    () => {
      setTaxFormDirty(false);
      setIsModalOpen(false);
    },
    isModalOpen,
  );
  const requestCloseTaxModal = () => { if (taxFormSaving) return; guardedCloseTaxModal(); };
  const { dialogProps: taxDialogProps } = useDialog(requestCloseTaxModal, isModalOpen);
  const deleteTax = async (id: string) => {
    if (deletingId) return;
    setDeletingId(id);
    try { await onDeleteTaxRate(id); } finally { setDeletingId(null); }
  };
  const [editingRate, setEditingRate] = useState<TaxRate | null>(null);
  const [activeTab, setActiveTab] = useState<'rates' | 'contractors' | 'reporting'>('rates');
  const [includeSE, setIncludeSE] = useState(false);
  
  // L-123 step 3e: when the loaded entries are capped and the year reaches before them, the server's sums
  const { activity, serverMonths } = useServerActivity(`${selectedYear}-01-01`, `${selectedYear}-12-31`);
  const taxMetrics = useMemo(() => {
    const fromServer = serverMonths ? yearFigures(activity, selectedYear, accounts) : null;
    const yearTransactions = (transactions || []).filter(tx => isPostable(tx) && civilYear(tx.date) === selectedYear);
    const accountById = new Map(accounts.map(a => [a.id, a]));
    
    const booked = calculateNetIncome(yearTransactions, accounts, undefined, undefined, homeCurrency);
    const grossIncome = fromServer ? fromServer.grossIncome : booked.income;
    const expenses = fromServer ? fromServer.expenses : booked.cogs + booked.expense;

    const netProfit = grossIncome - expenses;
    
    const incomeTaxConfig = taxRates.find(r => r.type === 'Income');
    
    let effectiveTaxRate = incomeTaxConfig?.rate ?? 0.21;
    // silent-catch: the estimate says which rate it used when it is not the one the person set for the year
    let rateSource: 'set' | 'default' | 'fallback' = incomeTaxConfig?.rate === undefined ? 'default' : 'set';
    if (incomeTaxConfig?.timeSeries && incomeTaxConfig.timeSeries.length > 0) {
      try {
        // Evaluate the tax rate specifically for the end of the selected fiscal year
        effectiveTaxRate = TruthEngine.resolveEffectiveValue(incomeTaxConfig.timeSeries, `${selectedYear}-12-31`);
        rateSource = 'set';
      } catch {
        rateSource = 'fallback';
      }
    }

    let seTax = 0;
    if (includeSE && netProfit > 0) {
      const seEarnings = netProfit * 0.9235;
      seTax = seEarnings * 0.153;
    }
    const taxableIncome = Math.max(0, netProfit - (seTax * 0.5));
    const incomeTax = taxableIncome * effectiveTaxRate;
    const estimatedTax = netProfit > 0 ? incomeTax + seTax : 0; 

    const salesTaxCollected = fromServer ? fromServer.salesTaxCollected : yearTransactions
      .flatMap(tx => (tx.lines || []).map(l => ({ line: l, tx })))
      .filter(({ line }) => accountById.get(line.accountId)?.name.toLowerCase().includes('sales tax'))
      .reduce((acc, { line, tx }) => acc - lineAmount(line, tx, homeCurrency), 0);

    return {
      grossIncome,
      expenses,
      netProfit,
      estimatedTax,
      salesTaxCollected,
      effectiveTaxRate,
      rateSource,
    };
  }, [transactions, selectedYear, accounts, taxRates, includeSE, serverMonths, activity, homeCurrency]);

  return (
    <div className="space-y-12 p-4 md:p-6 lg:p-10 w-full max-w-[1550px] mx-auto pb-20 animate-in fade-in duration-500">
      <ScreenDataNotice failedKeys={dataHealth.failedKeys} message={dataHealth.message} onRetry={dataHealth.retry} what={words('taxManager.screen')} />
      {/* Rule Header */}
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-8 border-b border-[var(--line)] pb-8">
        <div>
          <div className="flex items-center gap-2 text-xs font-black text-[var(--muted)] uppercase tracking-widest truncate mb-2">
            <Receipt size={24} className="text-[var(--muted)]" />
            {words('taxManager.fiscalComplianceProtocol')}
          </div>
          <h1 className="text-3xl font-black text-[var(--text)] tracking-tight uppercase font-display">{words('taxManager.taxReserveEstimator')}</h1>
          <p className="text-xs text-[var(--muted)] font-bold uppercase tracking-wider mt-1">{words('taxManager.roughTaxReserveEstimateNot')}</p>
        </div>

        <div className="flex flex-wrap items-center gap-4">
          <div className="relative">
             <select 
               aria-label={words('taxManager.taxReserveFiscalYear')}
               value={selectedYear}
               onChange={(e) => setSelectedYear(Number.parseInt(e.target.value, 10))}
               className="input-field px-6 py-3.5 bg-[var(--ink)] border border-[var(--line)] rounded-xl text-xs font-black uppercase tracking-widest text-[var(--text)] focus:outline-none focus:ring-2 focus:ring-[var(--line)] transition-all appearance-none cursor-pointer pe-10 shadow-sm"
             >
               {Array.from({ length: 4 }, (_, back) => workspaceYearMonth().year - 3 + back).map(year => (
                 <option key={year} value={year}>{words('taxManager.fiscalDomain', { year })}</option>
               ))}
             </select>
          </div>
          <div className="min-w-0 space-y-1"><button className="disabled:cursor-not-allowed disabled:opacity-50 flex items-center gap-2 px-6 py-3.5 bg-[var(--brass)] text-[var(--ink)] rounded-xl text-xs font-black uppercase tracking-widest hover:opacity-90 transition-all active:scale-95 shadow-md cursor-pointer" type="button" disabled aria-describedby="fiscal-export-help" title={words('taxManager.fiscalExportNotAvailableReview')} aria-label={words('taxManager.fiscalExport')}>
            <Download size={16} />
            {words('taxManager.fiscalExport')}
          </button>
            <p id="fiscal-export-help" className="text-xs text-[var(--muted)] max-w-sm">{words('taxManager.fiscalExportNotAvailableReview')}</p></div>
        </div>
      </div>

      {/* Tab Selector */}
      <div className="flex flex-wrap items-center gap-2 p-2 bg-[var(--ink)] border border-[var(--line)] rounded-xl w-fit shadow-sm">
        <button
          onClick={() => setActiveTab('rates')}
          className={cn(
            "px-6 py-3 rounded-xl text-xs font-black uppercase tracking-widest transition-all cursor-pointer active:scale-95",
            activeTab === 'rates' ? "bg-[var(--brass)] text-[var(--ink)] font-bold shadow-md" : "text-[var(--muted)] hover:text-[var(--text)]"
          )}
        >
          {words('taxManager.federalRatesProvisions')}
        </button>
        
        
      </div>

      {(
        <>
          {/* Deterministic Summary Cards */}
      <div className="grid grid-cols-1 md:grid-cols-4 gap-6">
        <div className="p-6 md:p-8 bg-[var(--surface)] rounded-xl border border-[var(--line)] shadow-sm relative overflow-hidden group">
          <div className="absolute technical-grid inset-0 opacity-[0.02] pointer-events-none" />
          <div className="flex justify-between items-start relative z-10 mb-4">
            <p className="text-xs font-black text-[var(--muted)] uppercase tracking-widest">{words('taxManager.estimatedLiability')}</p>
            <label className="flex items-center gap-2 cursor-pointer">
              <input type="checkbox" checked={includeSE} onChange={e => setIncludeSE(e.target.checked)} className="accent-[var(--brass)] w-3 h-3 cursor-pointer" />
              <span className="text-xs font-black text-[var(--text)] uppercase tracking-widest">{words('taxManager.inclSeTax')}</span>
            </label>
          </div>
          <p className="text-3xl md:text-4xl font-black text-[var(--text)] font-mono tracking-tighter relative z-10 tabular-nums">
            {formatCurrency(taxMetrics.estimatedTax, bookCurrency)}
          </p>
          <div className="mt-4 flex items-center gap-2 text-xs font-black text-[var(--brass-text)] uppercase tracking-widest bg-[var(--brass-soft)] p-2 rounded-lg border border-[var(--brass-line)] w-fit">
             <Calculator size={12} />
             {words('taxManager.basisEffFactor', { value: (percentOf(taxMetrics.estimatedTax, Math.max(1, taxMetrics.netProfit))).toFixed(1) })}
          </div>
          {taxMetrics.rateSource !== 'set' && (
            <p role="note" className="mt-3 text-xs text-[var(--text)] relative z-10">
              {words(taxMetrics.rateSource === 'default' ? 'taxManager.noIncomeTaxRateSet' : 'taxManager.datedIncomeTaxRateCould', { selectedYear, value: Math.round(taxMetrics.effectiveTaxRate * 1000) / 10 })}
            </p>
          )}
        </div>

        <div className="p-6 md:p-8 bg-[var(--surface)] rounded-xl border border-[var(--line)] shadow-sm relative overflow-hidden group">
          <div className="absolute technical-grid inset-0 opacity-[0.02] pointer-events-none" />
          <p className="text-xs font-black text-[var(--muted)] uppercase tracking-widest mb-4 relative z-10">{words('taxManager.indirectProvisioning')}</p>
          <p className="text-3xl md:text-4xl font-black text-[var(--text)] font-mono tracking-tighter relative z-10 tabular-nums">
            {formatCurrency(taxMetrics.salesTaxCollected, bookCurrency)}
          </p>
          <div className="mt-4 flex items-center gap-2 text-xs font-black text-[var(--pos)] uppercase tracking-widest bg-[var(--pos)]/10 p-2 rounded-lg border border-[var(--pos)]/20 w-fit">
             <ShieldCheck size={12} />
             {words('taxManager.100LockedFiling')}
          </div>
        </div>

        <div className="p-6 md:p-8 bg-[var(--surface)] rounded-xl border border-[var(--line)] shadow-sm relative overflow-hidden group">
          <div className="absolute technical-grid inset-0 opacity-[0.02] pointer-events-none" />
          <p className="text-xs font-black text-[var(--muted)] uppercase tracking-widest mb-4 relative z-10">{words('taxManager.fiscalPeriodYield')}</p>
          <p className="text-3xl md:text-4xl font-black text-[var(--text)] font-mono tracking-tighter relative z-10 tabular-nums">
            {formatCurrency(taxMetrics.netProfit, bookCurrency)}
          </p>
          <div className="mt-4 flex items-center gap-2 text-xs font-black text-[var(--muted)] uppercase tracking-widest bg-[var(--ink)] p-2 rounded-lg border border-[var(--line)] w-fit">
             <Activity size={12} />
             {words('taxManager.netTaxableMomentum')}
          </div>
        </div>

        <div className="p-6 md:p-8 bg-[var(--contrast-bg)] text-[var(--contrast-fg)] rounded-xl shadow-xl relative overflow-hidden group border border-[var(--line)]">
          <div className="absolute technical-grid inset-0 opacity-[0.03] pointer-events-none" />
          <p className="text-xs font-black text-[var(--muted)] uppercase tracking-widest mb-4 relative z-10">{words('taxManager.auditDeadline')}</p>
          <p className="text-3xl md:text-4xl font-black text-[var(--warn)] tracking-tighter font-display relative z-10">{words('taxManager.april15')}</p>
          <div className="mt-4 flex items-center gap-2 text-xs font-black text-[var(--warn)] uppercase tracking-widest bg-[var(--warn)]/10 p-2 rounded-lg border border-[var(--warn-line)]/20 w-fit">
             <Zap size={12} />
             {words('taxManager.tMinus84dCritical')}
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-8">
        {/* Rate Matrix */}
        <div className="lg:col-span-4 space-y-6">
          <div className="flex items-center justify-between">
            <h2 className="text-lg font-black text-[var(--text)] tracking-tight uppercase font-display">{words('taxManager.rateProtocols')}</h2>
            {canEdit && <button type="button" aria-label={words('taxManager.newTax')}
              onClick={() => {
                setEditingRate(null);
                setIsModalOpen(true);
              }}
              className="w-10 h-10 bg-[var(--contrast-bg)] text-[var(--contrast-fg)] rounded-xl flex items-center justify-center hover:brightness-95 transition-all shadow-md active:scale-95"
            >
              <Plus aria-hidden="true" size={18} />
            </button>}
          </div>

          <div className="space-y-4">
            {taxRates.length === 0 && (
              <EmptyState
                title={words('taxManager.noTaxCodesYet')}
                description={canEdit ? words('taxManager.addSalesPurchaseIncomePayroll') : words('taxManager.noTaxCodesConfiguredAsk')}
                actionLabel={canEdit ? words('taxManager.addFirstTaxCode') : undefined}
                onAction={canEdit ? () => { setEditingRate(null); setIsModalOpen(true); } : undefined}
              />
            )}
            {taxRates.map(rate => (
              <motion.div 
                key={rate.id}
                whileHover={{ x: 4 }}
                className="p-6 bg-[var(--surface)] rounded-xl border border-[var(--line)] shadow-sm relative overflow-hidden group hover:border-[var(--line)] transition-all"
              >
                <div className="absolute technical-grid inset-0 opacity-[0.02] pointer-events-none" />
                <div className="flex items-center justify-between relative z-10">
                  <div className="space-y-1">
                    <InlineEdit value={rate.name} label={words('taxManager.nameTax', { name: rate.name })} canEdit={canEdit}
                      validate={v => (String(v).trim() ? null : words('taxManager.taxNeedsName'))} onSave={v => onUpdateTaxRate(rate.id, { name: String(v) })}
                      className="text-sm font-black text-[var(--text)] leading-none uppercase tracking-tight" />
                    <p className="text-xs font-black text-[var(--muted)] uppercase tracking-widest">{words('taxManager.classification', { type: rate.type })}</p>
                  </div>
                  <div className="text-right">
                    {/* one-part taxes: type a new percentage; taxes with several parts change in the dialog */}
                    <InlineEdit kind="number" value={Math.round(rate.rate * 100000) / 1000} label={words('taxManager.rateTax', { name: rate.name })}
                      canEdit={canEdit && (rate.components?.length ?? 0) <= 1}
                      display={`${(rate.rate * 100).toFixed(rate.components?.some(c => !Number.isInteger(c.rate)) ? 3 : 1)}%`}
                      validate={v => (Number(v) >= 0 && Number(v) <= 100 ? null : words('taxManager.between0100'))}
                      onSave={v => saveRatePercent(rate, Number(v))}
                      className="text-2xl font-black font-mono text-[var(--text)] tracking-tighter" />
                    {rate.components && rate.components.length > 1 && <p className="text-xs text-[var(--muted)]">{rate.components.map(c => (c.compound ? words('taxManager.componentOnTop', { name: c.name, rate: c.rate }) : `${c.name} ${c.rate}%`)).join(' + ')}</p>}
                    {rate.treatment && rate.treatment !== 'standard' && <p className="text-xs text-[var(--muted)]">{TAX_TREATMENTS[rate.treatment]}</p>}
                    <div className="flex items-center justify-end gap-3 mt-2 opacity-100 md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100 transition-opacity">
                      {canEdit && <button type="button" aria-label={words('taxManager.editTax', { name: rate.name })} onClick={() => { setEditingRate(rate); setIsModalOpen(true); }} className="text-[var(--muted)] hover:text-[var(--text)] transition-colors"><Edit2 aria-hidden="true" size={14} /></button>}
                      {canEdit && <button type="button" disabled={deletingId !== null} aria-busy={deletingId === rate.id || undefined} aria-label={deletingId === rate.id ? words('taxManager.deletingTax', { name: rate.name }) : words('taxManager.deleteTax', { name: rate.name })} onClick={() => { void deleteTax(rate.id); }} className="text-[var(--muted)] hover:text-[var(--neg)] transition-colors"><Trash2 aria-hidden="true" size={14} /></button>}
                    </div>
                  </div>
                </div>
              </motion.div>
            ))}
          </div>
        </div>

        {/* Forensic Breakdown */}
        <div className="lg:col-span-8 space-y-6">
          <div className="flex items-center justify-between">
            <h2 className="text-lg font-black text-[var(--text)] tracking-tight uppercase font-display">{words('taxManager.liabilityMapping')}</h2>
            <div className="flex items-center gap-2 text-xs font-black text-[var(--muted)] uppercase tracking-widest">
               <Layers size={14} />
               {words('taxManager.crossAnalysisActive')}
            </div>
          </div>

          <div className="bg-[var(--surface)] rounded-xl border border-[var(--line)] overflow-hidden shadow-sm relative group">
            <div className="absolute technical-grid inset-0 opacity-[0.01] pointer-events-none" />
            <div className="overflow-x-auto" role="region" aria-label={words('taxManager.taxLiabilityAccounts')} tabIndex={0}>{/* NOSONAR: S6845 — tabIndex on scrollable region is the intentional axe scrollable-region-focusable pattern */}
              <GroupedRowTable
               caption={words('taxManager.taxLiabilityAccounts')}
               tableClassName="w-full text-start relative z-10 min-w-[700px]"
               head={[{ className: "bg-[var(--ink)] border-b border-[var(--line)]", cells: [
                 { scope: 'col', className: "px-6 py-5 text-xs font-black text-[var(--muted)] uppercase tracking-widest", content: words('taxManager.protocolDomain') },
                 { scope: 'col', className: "px-6 py-5 text-xs font-black text-[var(--muted)] uppercase tracking-widest text-right", content: words('taxManager.basis') },
                 { scope: 'col', className: "px-6 py-5 text-xs font-black text-[var(--muted)] uppercase tracking-widest text-center", content: words('taxManager.metric') },
                 { scope: 'col', className: "px-6 py-5 text-xs font-black text-[var(--text)] uppercase tracking-widest text-right bg-[var(--ink)]", content: words('taxManager.apportionment') },
               ] }]}
               groups={[{ className: "divide-y divide-[var(--line)]", rows: [
                 { key: 'federal', className: "hover:bg-[var(--ink)]/50 transition-all group/row", cells: [
                   { className: "px-6 py-6", content: <><p className="text-sm font-black text-[var(--text)] tracking-tight uppercase">{words('taxManager.federalCorporateLevy')}</p><p className="text-xs font-bold text-[var(--muted)] uppercase tracking-widest mt-1 font-mono">{words('taxManager.ircSec11Compliant')}</p></> },
                   { className: "px-6 py-6 text-right font-mono text-sm font-black text-[var(--text)] tabular-nums", content: formatCurrency(taxMetrics.netProfit, bookCurrency) },
                   { className: "px-6 py-6 text-center", content: <div className="inline-flex h-7 items-center px-3 bg-[var(--ink)] rounded-lg text-xs font-black text-[var(--muted)] uppercase tracking-widest border border-[var(--line)]">{words('taxManager.netProfit')}</div> },
                   { className: "px-6 py-6 text-right font-mono text-base font-black text-[var(--text)] bg-[var(--ink)]/50 group-hover/row:bg-[var(--ink)] tabular-nums", content: formatCurrency(taxMetrics.netProfit > 0 ? taxMetrics.netProfit * (taxRates.find(r => r.type === 'Income')?.rate ?? 0.21) : 0, bookCurrency) },
                 ] },
                 includeSE && { key: 'self-employment', className: "hover:bg-[var(--ink)]/50 transition-all group/row", cells: [
                   { className: "px-6 py-6", content: <><p className="text-sm font-black text-[var(--text)] tracking-tight uppercase">{words('taxManager.selfEmploymentTax')}</p><p className="text-xs font-bold text-[var(--muted)] uppercase tracking-widest mt-1 font-mono">{words('taxManager.secaProvision153')}</p></> },
                   { className: "px-6 py-6 text-right font-mono text-sm font-black text-[var(--text)] tabular-nums", content: formatCurrency(taxMetrics.netProfit, bookCurrency) },
                   { className: "px-6 py-6 text-center", content: <div className="inline-flex h-7 items-center px-3 bg-[var(--ink)] rounded-lg text-xs font-black text-[var(--muted)] uppercase tracking-widest border border-[var(--line)]">{words('taxManager.netProfit')}</div> },
                   { className: "px-6 py-6 text-right font-mono text-base font-black text-[var(--text)] bg-[var(--ink)]/50 group-hover/row:bg-[var(--ink)] tabular-nums", content: formatCurrency(taxMetrics.netProfit > 0 ? taxMetrics.netProfit * 0.153 : 0, bookCurrency) },
                 ] },
                 { key: 'consumption', className: "hover:bg-[var(--ink)]/50 transition-all group/row", cells: [
                   { className: "px-6 py-6", content: <><p className="text-sm font-black text-[var(--text)] tracking-tight uppercase">{words('taxManager.indirectConsumptionFlow')}</p><p className="text-xs font-bold text-[var(--muted)] uppercase tracking-widest mt-1 font-mono">{words('taxManager.salesUsePassThrough')}</p></> },
                   { className: "px-6 py-6 text-right font-mono text-sm font-black text-[var(--text)] tabular-nums", content: formatCurrency(taxMetrics.salesTaxCollected, bookCurrency) },
                   { className: "px-6 py-6 text-center", content: <div className="inline-flex h-7 items-center px-3 bg-[var(--ink)] rounded-lg text-xs font-black text-[var(--muted)] uppercase tracking-widest border border-[var(--line)]">GROSS_FLOW</div> },
                   { className: "px-6 py-6 text-right font-mono text-base font-black text-[var(--pos)] dark:text-[var(--pos)] bg-[var(--pos)]/10 group-hover/row:bg-[var(--pos)]/10 dark:group-hover/row:bg-[var(--pos)]/50 tabular-nums", content: formatCurrency(taxMetrics.salesTaxCollected, bookCurrency) },
                 ] },
               ] }]}
             />
            </div>
          </div>
        </div>
      </div>
      </>
      )}

      {/* Persistence Modal */}
      <AnimatePresence>
        {isModalOpen && (
          <div {...taxDialogProps} aria-labelledby="tax-rate-form-title" className="fixed inset-0 z-[600] flex items-center justify-center p-4">
            <motion.div 
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={requestCloseTaxModal}
              className="absolute inset-0 bg-[var(--surface)]/40 backdrop-blur-sm"
            />
            <motion.div
              initial={{ opacity: 0, scale: 0.95, y: 20 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.95, y: 20 }}
              tabIndex={0} className="relative w-full max-w-xl max-h-[90vh] overflow-y-auto bg-[var(--surface)] rounded-xl shadow-2xl border border-[var(--line)] p-8 md:p-12"
            >
              <div className="flex items-center justify-between mb-6">
                 <h2 id="tax-rate-form-title" className="text-xl font-bold text-[var(--text)]">{editingRate ? words('taxManager.editTax2') : words('taxManager.newTax')}</h2>
                 <button type="button" aria-label={words('taxManager.close')} onClick={requestCloseTaxModal} className="dialog-close w-10 h-10 rounded-full flex items-center justify-center text-[var(--muted)] border border-[var(--line)]">
                    <Plus size={20} className="rotate-45" aria-hidden="true" />
                 </button>
              </div>
              <TaxRateForm
                initial={editingRate}
                onDirtyChange={setTaxFormDirty}
                onSavingChange={setTaxFormSaving}
                onCancel={requestCloseTaxModal}
                onSave={async (data) => {
                  if (editingRate) await onUpdateTaxRate(editingRate.id, data, editingRate);
                  else await onAddTaxRate(data);
                  setTaxFormDirty(false);
                  setIsModalOpen(false);
                }}
              />
            </motion.div>
          </div>
        )}
      </AnimatePresence>
    </div>
  );
}


export default function TaxManagerScreen(props: TaxManagerProps) {
  return <LinkedRecordBoundary types={['taxRate']}><TaxManager {...props} /></LinkedRecordBoundary>;
}

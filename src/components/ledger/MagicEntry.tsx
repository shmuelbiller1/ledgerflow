import { useDialog, useGuardedClose } from '../../hooks/useDialog';
import React, { useState, useEffect, useId, useRef, useMemo } from 'react';
import { aiService } from '../../services/aiService';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { useAuthStore } from '../../stores/useAuthStore';
import { workspaceChangedSince } from '../../lib/saveWorkspace';
import { parseNaturalLanguageEntry } from '../../lib/algorithms/nl-parser';
import { Check, Wand2, Camera, X, Loader2, Edit2 } from 'lucide-react';
import { useTransactionActions } from '../../hooks/useTransactionActions';
import { toast } from 'sonner';
import { getLocalDateISO, formatCurrency, getCurrencyFractionDigits, formatDecimal, readAmountCents, amountStep, formatDate } from '../../lib/utils';
import { DOLLAR_BOOKS, SIGN_CURRENCIES, typedAmountText } from '../../lib/currencySign';
import { useBookCurrency } from '../../hooks/useBookCurrency';
import { fitsTypedEntry, planTypedEntry } from '../../lib/typedEntryPlan';
import { useBankRules } from '../../areas/banking/ui/useBankRules';
import { isCollectionCapped } from '../../lib/ledgerCollections';
import { getIsoCurrency } from '../../lib/isoCurrencyReference';
import VoiceInputButton from '../intelligence/VoiceInputButton';
import { useUiLanguage } from '../../lib/i18n/useUiLanguage';
import AsyncButton from '../ui/AsyncButton';
import { focusOnMount } from '../../lib/focusOnMount';
import { resolveAccountRole } from '../../lib/accountUtils';
import { accountUses, fieldUses, rankBest, rankStrings, todayKey } from '../../lib/suggestionRanking';
import { ledgerWords } from '../../locales/areas/ledger';
import { useArea } from '../../locales/useArea';

const PREFIXED_DOLLARS: Record<string, string> = { US: 'USD', C: 'CAD', CA: 'CAD', A: 'AUD', AU: 'AUD', NZ: 'NZD', HK: 'HKD', S: 'SGD', SG: 'SGD', R: 'BRL', MX: 'MXN' };

/**
 * Whether the currencies a typed sentence names ('$80', '80 EUR') all fit books kept in `books`.
 * A bare '$' is any dollar, so it fits dollar books; two different markers never fit.
 */
/** ISO codes that are also everyday English words: written in lower or mixed case they are prose ('20 top up'). */
const CODES_THAT_ARE_WORDS = new Set(['ALL', 'BAM', 'BOB', 'COP', 'CUP', 'ERN', 'GEL', 'MAD', 'MOP', 'NAD', 'PEN', 'RON', 'RUB', 'SOS', 'TOP', 'TRY']);

function typedCurrencyProblem(text: string, books?: string): string | null {
  const named = new Set<string>();
  // any ISO 4217 code written in capitals next to the amount ('80 SEK', 'BRL 80') or anywhere ('from USD account');
  // in lower or mixed case a code counts too ('80 thb'), except codes that are everyday words: those are prose,
  // not currencies ('Paid 20 top up' is not Tongan paʻanga, '30 all day' not lek, '2 cup' not Cuban pesos)
  const codeWords = [
    ...[...text.matchAll(/\d\s*([A-Za-z]{3})\b|\b([A-Za-z]{3})\s*\d/g)].map(m => m[1] || m[2])
      .filter(w => w === w.toUpperCase() || !CODES_THAT_ARE_WORDS.has(w.toUpperCase())),
    // Standalone codes remain uppercase-only, so ordinary prose like "for" is not treated as a currency.
    ...[...text.matchAll(/\b([A-Z]{3})\b/g)].map(m => m[1]),
  ];
  for (const w of codeWords) {
    const code = w.toUpperCase() === 'NIS' ? 'ILS' : w.toUpperCase();
    if (getIsoCurrency(code)) named.add(code);
  }
  for (const m of text.matchAll(/[€£₪¥₹]/g)) named.add(SIGN_CURRENCIES[m[0]]);
  // a dollar sign with letters in front names its currency ('R$' reais, 'CA$', 'MX$'); an unknown prefix is refused
  for (const m of text.matchAll(/\b([A-Za-z]{1,3})\$/g)) named.add(PREFIXED_DOLLARS[m[1].toUpperCase()] ?? `${m[1].toUpperCase()}$`);
  const dollar = /(?<![A-Za-z])\$/.test(text);
  if (named.size > 1 || (dollar && [...named].some(c => !DOLLAR_BOOKS.has(c)))) return ledgerWords.t('magicEntry.sentenceNamesMoreThanOne');
  const currency = [...named][0] ?? (dollar ? (DOLLAR_BOOKS.has(books ?? '') ? books : 'USD') : null);
  if (currency && currency !== books) return ledgerWords.t('magicEntry.amountButYourBooksUse', { currency, books: String(books) });
  return null;
}

export default function MagicEntry({ isOpen, onClose }: { isOpen?: boolean; onClose?: () => void; onAdd?: (data: Partial<import("../../types").Transaction> & { amount: number }) => void; categories?: string[]; accounts?: import("../../types").ChartAccount[]; projects?: string[]; autoRules?: import("../../types").AutoRule[]; patternCache?: Record<string, unknown> }) {
  const words = useArea(ledgerWords);
  const language = useUiLanguage();
  const formId = useId();
  const [isAiParsing, setIsAiParsing] = useState(false);
  const [text, setText] = useState('');
  const [parsed, setParsed] = useState<{ action?: string; amount: number; description?: string; payee?: string; method?: string; dateStr?: string } | null>(null);
  // MU-01: the amount box and the parse read and write the books' own minor units.
  const booksCurrency = useAuthStore.getState().getCurrentWorkspace()?.currency;
  // the examples name the books' own currency, so one that is pressed is accepted
  const shownCurrency = useBookCurrency();
  const earnedText = `earned ${typedAmountText(1500, shownCurrency)} client retainer check today`;
  const paidText = `paid ${typedAmountText(80, shownCurrency)} lunch card yesterday`;
  const [, setReceiptMode] = useState(false);
  const [isEditing, setIsEditing] = useState(false);
  const { handleQuickAdd, handleParseReceipt } = useTransactionActions();
  // one id per draft: a retry after an unknown reply reuses it, so the server cannot post the entry twice
  const operationId = useRef<string | null>(null);
  // a changed sentence or edited amount, date or account is a new entry with a new id
  // EU-B6: the account comes from a bank rule or the payee's history, or the person chooses it; never the first one found
  const [chosenAccountId, setChosenAccountId] = useState('');
  const [chosenMoneyAccountId, setChosenMoneyAccountId] = useState('');
  const workspace = useAuthStore(s => s.getCurrentWorkspace());
  const [rules] = useBankRules(workspace?.id, isOpen !== false);
  const accounts = useLedgerStore(s => s.accounts);
  const history = useLedgerStore(s => s.transactions);
  const historyIncomplete = useLedgerStore(s => isCollectionCapped(s.truncatedCollections, 'transactions'));
  const dimensionNodes = useLedgerStore(s => s.dimensionNodes);
  const plan = useMemo(() => parsed ? planTypedEntry({
    text, amountCents: Math.abs(parsed.amount || 0), isExpense: (parsed.action || 'expense') === 'expense',
    description: parsed.description || '', parsedPayee: parsed.payee || undefined, accounts, rules, history, nodes: dimensionNodes || [],
    labelNames: Object.fromEntries((workspace?.dimensions || []).map(d => [d.id, d.name])),
    currency: shownCurrency, format: cents => formatCurrency(cents, booksCurrency), chosenAccountId, chosenMoneyAccountId,
    date: parsed.dateStr || getLocalDateISO(), historyIncomplete,
  }) : null, [parsed, text, accounts, rules, history, historyIncomplete, dimensionNodes, workspace?.dimensions, booksCurrency, shownCurrency, chosenAccountId, chosenMoneyAccountId]);
  const typedAccounts = accounts.filter(a => !a.isArchived && !a.archived && a.isActive !== false && fitsTypedEntry(a, plan?.isExpense ?? true));
  // KBD-2: the money accounts used most, and earlier descriptions, best first
  const methodChoices = useMemo(() => {
    const today = todayKey();
    const money = accounts.filter(a => !a.isArchived && resolveAccountRole(a) === 'cash');
    return rankBest(money, { idOf: a => a.id, nameOf: a => a.name, uses: accountUses(history, today) }).map(a => a.name);
  }, [accounts, history]);
  const descriptionChoices = useMemo(() => rankStrings([], fieldUses(history, t => t.description, todayKey())).slice(0, 200), [history]);
  useEffect(() => { operationId.current = null; }, [parsed, chosenAccountId, chosenMoneyAccountId]);

  const isModal = isOpen !== undefined;
  const entryDirty = Boolean(text.trim() || parsed || chosenAccountId || chosenMoneyAccountId);
  const requestClose = useGuardedClose(
    entryDirty,
    words('magicEntry.entry'),
    () => {
      setText('');
      setParsed(null);
      setChosenAccountId('');
      setChosenMoneyAccountId('');
      setIsEditing(false);
      onClose?.();
    },
    isOpen !== false,
  );
  const { dialogProps: overlayDialogProps, titleId: overlayTitleId } = useDialog(requestClose, !!isModal && isOpen !== false);

  const handleParse = (val: string) => {
    setText(val);
    // a new sentence is a new entry: an account chosen for the last one does not carry over
    setChosenAccountId('');
    setChosenMoneyAccountId('');
    if (val.length < 5) {
      setParsed(null);
    }
  };

  useEffect(() => {
    if (text.length < 5) return;
    const timer = setTimeout(async () => {
      setIsAiParsing(true);
      // MU-01: the fallback parse reads the amount in the books' own minor units.
      const booksCurrency = useAuthStore.getState().getCurrentWorkspace()?.currency;
      try {
        const { accounts, projects } = useLedgerStore.getState();
        const catNames = accounts.map(a => a.name);
        const projNames = projects.map(p => p.name) || [];
        const resultArr = await aiService.parseMagicEntry(text, catNames, accounts, projNames);
        if (resultArr && resultArr.length > 0) {
          const r = resultArr[0];
          setParsed({
            action: r.amountCents < 0 ? 'expense' : 'revenue',
            amount: Math.abs(r.amountCents),
            description: r.description,
            method: r.dimensions?.account || 'Default',
            dateStr: r.date
          });
        } else {
          const fallback = parseNaturalLanguageEntry(text, booksCurrency);
          setParsed({
            action: fallback.action,
            amount: fallback.amountCents || 0,
            description: fallback.description,
            payee: fallback.payee,
            method: fallback.method,
            dateStr: fallback.dateStr
          });
        }
      } catch {
        const fallback = parseNaturalLanguageEntry(text, booksCurrency);
        setParsed({
          action: fallback.action,
          amount: fallback.amountCents || 0,
          description: fallback.description,
          payee: fallback.payee,
          method: fallback.method,
          dateStr: fallback.dateStr
        });
      } finally {
        setIsAiParsing(false);
      }
    }, 800);
    return () => clearTimeout(timer);
  }, [text]);

  const handleUploadReceipt = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    // Call it normally as a hook if we can, but since this is inside a component, we can destructure it at the top level.
    if (handleParseReceipt) {
      await handleParseReceipt(file);
      if (onClose) onClose();
    }
  };

  const handleSave = async () => {
    if (!parsed) return;
    {
       // the quick-entry window used to hand only { amount } to onAdd, which the save ignores: the entry
       // reached the server with no lines and was refused ('at least 2 lines required'). Build both lines here.
       const actionType = parsed.action || 'expense';
       const isExp = actionType === 'expense';

       const amt = Math.abs(parsed.amount || 0);
       if (!amt) {
         toast.error(words('magicEntry.enterAmountExamplePaid45', { amount: typedAmountText(45, shownCurrency) }));
         return;
       }
       // the sentence's money is posted as-is: '$80' in euro books must not become €80
       const booksCurrency = useAuthStore.getState().getCurrentWorkspace()?.currency;
       const currencyProblem = typedCurrencyProblem(text, booksCurrency);
       if (currencyProblem) {
         toast.error(currencyProblem);
         return;
       }
       // quick entry reads amounts in cents; books kept in whole yen or in 3-decimal units would be scaled wrongly
       if (getCurrencyFractionDigits(booksCurrency) !== 2) {
         toast.error(words('magicEntry.quickEntryWorksTwoDecimal', { booksCurrency: String(booksCurrency) }));
         return;
       }
       // EU-B6: post only to the accounts the plan shows; when it asks, the person answers first
       if (!plan || !plan.moneyAccounts.length) {
         toast.error(words('magicEntry.cannotPostEntryAddCash'));
         return;
       }
       if (plan.question || !plan.accountId || !plan.cashAccountId || plan.accountId === plan.cashAccountId) {
         toast.error(plan.question || words('magicEntry.chooseAccountFirst'));
         return;
       }
       const labels = Object.keys(plan.labels).length ? plan.labels : undefined;
       const savedIn = useAuthStore.getState().currentWorkspaceId;
       operationId.current ??= `qe-${crypto.randomUUID()}`;
       const saved = await handleQuickAdd({
         currency: booksCurrency,
         description: plan.description || parsed.description || 'Natural Language Entry',
         ...(plan.payee ? { payee: plan.payee } : {}),
         ...(labels ? { dimensions: labels } : {}),
         totalAmountCents: amt,
         date: parsed.dateStr || getLocalDateISO(),
         type: actionType as import("../../types").Transaction['type'],
         lines: [
           {
             accountId: plan.accountId,
             accountName: plan.accountName,
             description: plan.description,
             amountCents: isExp ? amt : -amt,
             ...(labels ? { dimensions: labels } : {}),
           },
           {
             accountId: plan.cashAccountId,
             accountName: plan.cashAccountName,
             amountCents: isExp ? -amt : amt
           }
         ]
       }, operationId.current);
       // handleQuickAdd says "added" itself once the server saved it
       if (!saved) return;
       // a reply after the user opened other books belongs to the old window: leave the new one and its draft alone
       if (workspaceChangedSince(savedIn)) return;
       operationId.current = null;
    }
    setText('');
    setParsed(null);
    setReceiptMode(false);
    setIsEditing(false);
    if (onClose) onClose();
  };

  const content = (
    <div className="p-6 space-y-6">
      <div className="relative">
        <input 
          aria-label={words('magicEntry.describeTransaction')}
          ref={focusOnMount}
          className="input-field w-full text-lg py-6 pl-12 pr-32 rounded-xl border border-[var(--line)] bg-[var(--panel)] text-[var(--text)] shadow-sm focus:outline-none focus:ring-2 focus:ring-[var(--focus)] focus:border-[var(--focus)] placeholder:text-[var(--faint)]"
          placeholder={words('magicEntry.eGPaid40Gas', { amount: typedAmountText(40, shownCurrency) })}
          value={text}
          onChange={(e) => handleParse(e.target.value)}
        />
        {isAiParsing ? <Loader2 aria-hidden="true" className="absolute left-4 top-1/2 -translate-y-1/2 text-[var(--brass-text)] w-5 h-5 animate-spin" /> : <Wand2 aria-hidden="true" className="absolute left-4 top-1/2 -translate-y-1/2 text-[var(--brass-text)] w-5 h-5" />}
        <label htmlFor={`${formId}-receipt`} className="absolute right-2 top-1/2 -translate-y-1/2 text-[var(--muted)] hover:text-[var(--text)] hover:bg-[var(--elevated)] px-3 py-2 rounded-lg font-medium text-sm flex items-center transition-colors cursor-pointer">
          <Camera aria-hidden="true" className="w-4 h-4 mr-2" /> {words('magicEntry.snapReceipt')}
          <input id={`${formId}-receipt`} type="file" accept="image/*" className="hidden" onChange={handleUploadReceipt} />
        </label>
      </div>
      <VoiceInputButton value={text} onChange={handleParse} language={language} label={words('magicEntry.speakEntry')} />

      {parsed && (
        <div className="mt-8 bg-[var(--panel)] border border-[var(--line)] rounded-xl p-6">
          <div className="flex items-center justify-between mb-4">
            <h3 className="text-sm font-semibold text-[var(--muted)] uppercase tracking-wider">{words('magicEntry.weUnderstood')}</h3>
          </div>
          {isEditing ? (
            <div className="grid grid-cols-2 gap-y-4 gap-x-8">
              <div>
                <p className="text-xs text-[var(--faint)] mb-1">{words('magicEntry.amount', { booksCurrency: booksCurrency ?? '' })}</p>
                <input 
                  aria-label={words('accountantQueueView.amount')}
                  type="number" 
                  step={amountStep(booksCurrency)}
                  className="input-field w-full bg-[var(--surface)] border border-[var(--line)] rounded p-2 text-sm focus:outline-none focus:border-[var(--focus)] text-[var(--text)]"
                  value={parsed.amount ? formatDecimal(parsed.amount, booksCurrency) : ''}
                  onChange={(e) => setParsed({...parsed, amount: readAmountCents(e.target.value, { currency: booksCurrency }) ?? 0})}
                />
              </div>
              <div>
                <p className="text-xs text-[var(--faint)] mb-1">{words('magicEntry.action')}</p>
                <select 
                  aria-label={words('magicEntry.action')}
                  className="input-field w-full bg-[var(--surface)] border border-[var(--line)] rounded p-2 text-sm focus:outline-none focus:border-[var(--focus)] text-[var(--text)]"
                  value={parsed.action}
                  onChange={(e) => { setParsed({...parsed, action: e.target.value}); setChosenAccountId(''); }}
                >
                  <option value="expense">{words('magicEntry.expenseOut')}</option>
                  <option value="revenue">{words('magicEntry.revenue')}</option>
                </select>
              </div>
              <div>
                <p className="text-xs text-[var(--faint)] mb-1">{words('magicEntry.method')}</p>
                <input 
                  aria-label={words('magicEntry.method')}
                  list={`${formId}-methods`}
                  type="text" 
                  className="input-field w-full bg-[var(--surface)] border border-[var(--line)] rounded p-2 text-sm focus:outline-none focus:border-[var(--focus)] text-[var(--text)]"
                  value={parsed.method}
                  onChange={(e) => setParsed({...parsed, method: e.target.value})}
                />
                <datalist id={`${formId}-methods`}>{methodChoices.map(m => <option key={m} value={m} />)}</datalist>
              </div>
              <div>
                <p className="text-xs text-[var(--faint)] mb-1">{words('accountantQueueView.date')}</p>
                <input 
                  aria-label={words('accountantQueueView.date')}
                  type="date" 
                  className="input-field w-full bg-[var(--surface)] border border-[var(--line)] rounded p-2 text-sm focus:outline-none focus:border-[var(--focus)] text-[var(--text)]"
                  value={parsed.dateStr}
                  onChange={(e) => setParsed({...parsed, dateStr: e.target.value})}
                />
              </div>
              <div className="col-span-2">
                <p className="text-xs text-[var(--faint)] mb-1">{words('magicEntry.descriptionCategory')}</p>
                <input 
                  aria-label={words('magicEntry.descriptionCategory')}
                  list={`${formId}-descriptions`}
                  type="text" 
                  className="input-field w-full bg-[var(--surface)] border border-[var(--line)] rounded p-2 text-sm focus:outline-none focus:border-[var(--focus)] text-[var(--text)]"
                  value={parsed.description}
                  onChange={(e) => setParsed({...parsed, description: e.target.value})}
                />
                <datalist id={`${formId}-descriptions`}>{descriptionChoices.map(d => <option key={d} value={d} />)}</datalist>
              </div>
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-y-4 gap-x-8">
              <div>
                <p className="text-xs text-[var(--faint)] mb-1">{words('accountantQueueView.amount')}</p>
                <p className={`text-xl font-bold tabular-nums ${parsed.action === 'expense' ? 'text-[var(--neg)]' : 'text-[var(--pos)]'}`}>
                  {words(parsed.action === 'expense' ? 'magicEntry.out' : 'magicEntry.in', { amount: formatCurrency(Math.abs(parsed.amount), booksCurrency) })}
                </p>
              </div>
              <div>
                <p className="text-xs text-[var(--faint)] mb-1">{words('magicEntry.method')}</p>
                <p className="text-lg font-medium text-[var(--text)]">{parsed.method}</p>
              </div>
              <div>
                <p className="text-xs text-[var(--faint)] mb-1">{words('magicEntry.descriptionCategory')}</p>
                <p className="text-lg font-medium text-[var(--text)] capitalize">{parsed.description || words('magicEntry.general')}</p>
              </div>
              <div>
                <p className="text-xs text-[var(--faint)] mb-1">{words('accountantQueueView.date')}</p>
                <p className="text-lg font-medium text-[var(--text)]">{formatDate(parsed.dateStr)}</p>
              </div>
            </div>
          )}
          {plan && (
            <div className="mt-4 space-y-2">
              <p className="text-xs text-[var(--faint)]">{words('magicEntry.posts')}</p>
              <p className="text-base font-semibold text-[var(--text)]" data-testid="magic-entry-preview">{plan.preview}</p>
              {(plan.question || plan.because || plan.unknownLabels.length > 0) && (
                <p className={`text-xs ${plan.question ? 'text-[var(--warn)]' : 'text-[var(--muted)]'}`} role={plan.question ? 'status' : undefined}>
                  {plan.unknownLabels.length > 0 ? words('magicEntry.noLabelValue', { question: plan.question || `${plan.because}${plan.cashBecause ? ` · ${plan.cashAccountName}: ${plan.cashBecause}` : ''}`, unknownLabels: plan.unknownLabels.join('", "') }) : plan.question || `${plan.because}${plan.cashBecause ? ` · ${plan.cashAccountName}: ${plan.cashBecause}` : ''}`}
                </p>
              )}
              {plan.amountCents > 0 && (!plan.accountId || chosenAccountId) && (
                <label className="flex flex-col gap-1 text-xs text-[var(--muted)]">{words('activeFilterChips.account')}
                  <select aria-label={words('magicEntry.accountEntry')} value={chosenAccountId} onChange={e => setChosenAccountId(e.target.value)}
                    className="input-field min-h-11 bg-[var(--surface)] border border-[var(--line)] rounded p-2 text-sm text-[var(--text)]">
                    <option value="">{words('journalEntryModal.choose')}</option>
                    {typedAccounts.map(a => <option key={a.id} value={a.id}>{a.code ? `${a.code} ` : ''}{a.name}</option>)}
                  </select>
                </label>
              )}
              {plan.amountCents > 0 && (plan.moneyAccounts.length > 1 || (!plan.cashAccountId && plan.moneyAccounts.length > 0)) && (
                <label className="flex flex-col gap-1 text-xs text-[var(--muted)]">{plan.isExpense ? words('magicEntry.paidFrom') : words('magicEntry.paidInto')}
                  <select aria-label={words('magicEntry.bankCashCardAccountEntry')} value={chosenMoneyAccountId || plan.cashAccountId || ''} onChange={e => setChosenMoneyAccountId(e.target.value)}
                    className="input-field min-h-11 bg-[var(--surface)] border border-[var(--line)] rounded p-2 text-sm text-[var(--text)]">
                    {!plan.cashAccountId && <option value="">{words('journalEntryModal.choose')}</option>}
                    {plan.moneyAccounts.map(a => <option key={a.id} value={a.id}>{a.code ? `${a.code} ` : ''}{a.name}</option>)}
                  </select>
                </label>
              )}
            </div>
          )}

          <div className="mt-6 flex flex-col sm:flex-row gap-3">
            {!isEditing ? (
              <button 
                className="w-full sm:w-1/3 bg-[var(--surface)] border border-[var(--line)] text-[var(--text)] font-medium py-3 px-4 rounded-xl transition-colors hover:bg-[var(--elevated)] shadow-sm flex items-center justify-center"
                onClick={() => setIsEditing(true)}
              >
                <Edit2 aria-hidden="true" className="w-4 h-4 mr-2" /> {words('magicEntry.editDetails')}
              </button>
            ) : (
              <button 
                className="w-full sm:w-1/3 bg-[var(--surface)] border border-[var(--line)] text-[var(--text)] font-medium py-3 px-4 rounded-xl transition-colors hover:bg-[var(--elevated)] shadow-sm flex items-center justify-center"
                onClick={() => setIsEditing(false)}
              >
                {words('magicEntry.doneEditing')}
              </button>
            )}
            <AsyncButton 
              className="w-full sm:flex-1 bg-[var(--brass)] text-[var(--ink)] font-bold py-3 px-4 rounded-xl flex items-center justify-center transition-opacity hover:opacity-90 shadow-md"
              onClick={handleSave}
              loadingText={words('magicEntry.saving')}
            >
              <Check aria-hidden="true" className="w-4 h-4 mr-2" /> {words('magicEntry.looksRightSave')}
            </AsyncButton>
          </div>
        </div>
      )}
      
      <div className="flex flex-wrap gap-2 justify-center pt-4">
        <span className="text-xs text-[var(--muted)]">{words('magicEntry.tryTyping')}</span>
        <button className="text-xs bg-[var(--surface)] border border-[var(--line)] text-[var(--text)] px-2 py-0.5 rounded cursor-pointer hover:bg-[var(--elevated)]" type="button" onClick={() => handleParse(earnedText)}>{earnedText}</button>
        <button className="text-xs bg-[var(--surface)] border border-[var(--line)] text-[var(--text)] px-2 py-0.5 rounded cursor-pointer hover:bg-[var(--elevated)]" type="button" onClick={() => handleParse(paidText)}>{paidText}</button>
      </div>
    </div>
  );

  if (isOpen === false) return null;

  if (isModal) {
    return (
      <div {...overlayDialogProps} className="fixed inset-0 z-[300] flex items-center justify-center p-4">
        <div role="presentation" aria-hidden="true" className="absolute inset-0 bg-[var(--surface)]/60 backdrop-blur-sm" onClick={requestClose} />
        <div className="relative w-full max-w-2xl bg-[var(--surface)] rounded-xl shadow-2xl border border-[var(--line)] overflow-hidden">
          <div className="flex items-center justify-between p-6 border-b border-[var(--line)]">
            <div>
              <h2 id={overlayTitleId} className="text-2xl font-bold tracking-tight">{words('magicEntry.magicEntry')}</h2>
              <p className="text-[var(--muted)]">{words('magicEntry.justTypeWhatHappenedNo')}</p>
            </div>
            {onClose && (
              <button aria-label={words('journalEntryModal.close')} onClick={requestClose} className="dialog-close p-2 hover:bg-[var(--surface)] rounded-full text-[var(--muted)]"><X aria-hidden="true" className="w-5 h-5" /></button>
            )}
          </div>
          {content}
        </div>
      </div>
    );
  }

  // Full page view
  return (
    <div className="p-6 max-w-2xl mx-auto space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">{words('magicEntry.magicEntry')}</h1>
        <p className="text-[var(--muted)]">{words('magicEntry.justTypeWhatHappenedNo')}</p>
      </div>
      <div className="bg-[var(--surface)] rounded-xl shadow-sm border border-[var(--line)] overflow-hidden">
        {content}
      </div>
    </div>
  );
}

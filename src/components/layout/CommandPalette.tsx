import { groupPaletteResults } from '../../lib/paletteGroups';
import { exactDocumentMatches, numberedResult, useNumberedRecords } from './paletteDocuments';
import { normalizeSearchText } from '../../lib/textNormalization';
import type { RecordRef } from '../../lib/recordLinks';
import { useRecentRecordsStore } from '../../stores/useRecentRecordsStore';
import { recentRecordLabel } from '../../lib/recentRecordLabel';
import { RecentRecordName } from './RecentRecordName';
interface PaletteResult { record?: RecordRef; id: string; type: string; label: string; category: string; actionId?: string; payload?: unknown; icon?: React.ReactNode; snippet?: string; mark?: string; terms?: string[]; nav?: { recordType?: string; tab?: string; sub?: string }; recordKey?: string }
import React, { useCallback, useEffect, useRef, useState, useMemo } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { Search, Loader2, ArrowRight, FileText, User, Building, FolderKanban, Tags, DollarSign, Zap, FolderPlus, BookOpen, Activity, Sparkles } from 'lucide-react';
import { toast } from 'sonner';
import { SYSTEM_COMMANDS, ANALYTICAL_LENSES_REGISTRY } from '../../config/registry';
import { parseSearchQuery } from '../../areas/search/domain/searchQuery';
import { figureQuestion, highlightParts, runServerSearch, searchHelp, type ServerSearchAnswer } from '../../areas/search/ui/searchHelpers';
import SearchResultsPage, { type SearchPageItem, type SearchResultGroup } from '../../areas/search/ui/SearchResultsPage';
import { useUIStore } from '../../stores/useUIStore';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { useAuthStore } from '../../stores/useAuthStore';
import { recentWorkspaceIds, rememberWorkspace, switcherRows } from '../../lib/workspaceSwitcher';
import { parseNaturalLanguageEntry, ParsedCommandIntent } from '../../lib/algorithms/nl-parser';
import { useShallow } from 'zustand/react/shallow';
import type { DimensionNode, Transaction } from '../../types';
import { formatDate, getLocalDateISO, resolveAccountName, formatCurrency } from '../../lib/utils';
import { useTransactionActions } from '../../hooks/useTransactionActions';
import { useEntityOperations } from '../../hooks/useEntityOperations';
import { isPostable, lineAmount, baseAbsoluteTotal } from '../../lib/txFilters';
import { useTimeout } from '../../hooks/useTimeout';
import { useLedgerCollections } from '../../hooks/useLedgerCollections';
import { useDialog } from '../../hooks/useDialog';
import { focusOnMount } from '../../lib/focusOnMount';
import { type PinnedPage } from '../../lib/pinnedPages';
import { featureCatalog, featureAreaLabel } from '../../lib/featureCatalog';
import { searchFeatures } from '../../lib/featureSearch';
import { canUseFeature, guidanceFor, runFeatureAction } from '../../lib/featureActions';
import { moduleOfTab, isModuleOn } from '../../lib/modules';
import { featureSearch } from '../../locales/areas/featureSearch';
import { useArea } from '../../locales/useArea';
import { useCurrentRole } from '../../hooks/useCurrentRole';
import { inBackground } from '../../lib/inBackground';
import { isCollectionCapped } from '../../lib/ledgerCollections';
import { typedAmountText } from '../../lib/currencySign';
import { fitsTypedEntry, planTypedEntry } from '../../lib/typedEntryPlan';
import { useEntryWho } from '../../areas/reports/ui/useEntryParties';
import { useBankRules } from '../../hooks/useBankRules';
import { layoutWords } from '../../locales/areas/layout';
import { createLabelSearch, readLabelAsks } from '../../lib/labelSearch';
import { useLabelCatalog } from '../../hooks/useLabelCatalog';

/** A typed sentence as search terms: quoted phrases stay whole, and the quotes themselves are not searched for. */
function readSearchTerms(text: string): string[] {
  const terms: string[] = [];
  const pattern = /"([^"]*)"|'([^']*)'|(\S+)/g;
  for (const match of text.matchAll(pattern)) {
    const term = normalizeSearchText(match[1] ?? match[2] ?? match[3]).trim();
    if (term) terms.push(term);
  }
  return terms;
}

function MarkedText({ text, marks }: { text: string; marks: string[] }) {
  return <>{highlightParts(text, marks).map((part, index) => part.mark
    ? <mark key={index} className="rounded bg-[var(--brass-soft)] px-0.5 font-semibold text-[var(--text)] underline decoration-[var(--brass)] decoration-2 underline-offset-2">{part.text}</mark>
    : <React.Fragment key={index}>{part.text}</React.Fragment>)}</>;
}

interface CommandPaletteProps {
  isOpen: boolean;
  onClose: () => void;
  onAction?: (action: string, details?: unknown) => void;
  onQuery?: (q: string) => Promise<unknown>;
  recentQueries?: string[];
}

export default function CommandPalette({ isOpen, onClose, onAction }: CommandPaletteProps) {
  const words = useArea(layoutWords);
  const role = useCurrentRole();
  const executingRef = useRef(false);
  const closePalette = useCallback(() => { if (executingRef.current) return; onClose(); }, [onClose]);
  const { dialogProps, titleId } = useDialog(closePalette, isOpen);
  const [query, setQuery] = useState('');
  const [isExecuting, setIsExecuting] = useState(false);
  const [serverAnswer, setServerAnswer] = useState<ServerSearchAnswer | null>(null);
  const [serverLoading, setServerLoading] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const { setSafeTimeout } = useTimeout();
  const language = useUIStore(state => state.language);
  const ledger = useLedgerStore(useShallow(state => ({
    transactions: state.transactions,
    projects: state.projects,
    customers: state.customers,
    vendors: state.vendors,
    accounts: state.accounts,
    invoices: state.invoices,
    bills: state.bills,
    recurring: state.recurring,
    inventory: state.inventory,
    bankLines: state.bankLines,
  })));
  useLedgerCollections('bills', 'customers', 'invoices', 'vendors', 'recurring', 'inventory', 'bankLines');
  const numbered = useNumberedRecords();
  const labelCatalog = useLabelCatalog();
  const whoOf = useEntryWho(ledger.transactions, isOpen && query.length >= 2);
  const exactMatches = useMemo(() => exactDocumentMatches(numbered, query), [numbered, query]);
  const recentRecords = useRecentRecordsStore(state => state.records);
  const { handleQuickAdd } = useTransactionActions();
  const { addEntity } = useEntityOperations();

  // Parse natural language intent live from search query
  // EU-B6: the account comes from the bank rules or the payee's history, never "the first expense account"; the
  // preview is in the workspace currency and is confirmed before anything posts
  const workspace = useAuthStore(s => s.getCurrentWorkspace());
  // the books' currency: the workspace's own, else the open books' (the store already resolved an old workspace's)
  const openBooksCurrency = useLedgerStore(s => s.baseCurrency);
  const booksCurrency = workspace?.currency || openBooksCurrency;
  // MU-01: the typed amount is read in the workspace currency's minor units, the currency it posts in.
  // A query that is a record's own number opens that record: it is never offered as a new entry.
  const parsedIntent: ParsedCommandIntent = useMemo(() => {
    if (exactMatches.length) return { type: 'unknown', displaySummary: '' };
    const intent = parseNaturalLanguageEntry(query, booksCurrency);
    // #2001: a viewer may search by sentence; only the kinds that write are refused, here and on execute
    if (role === 'viewer' && (intent.type === 'transaction' || intent.type === 'project')) return { type: 'unknown', displaySummary: '' };
    return intent;
  }, [query, booksCurrency, exactMatches, role]);
  const dimensionNodes = useLedgerStore(s => s.dimensionNodes);
  const [chosenAccountId, setChosenAccountId] = useState('');
  // EU-B6: the bank, cash or card account, when the plan has to ask which one
  const [chosenMoneyAccountId, setChosenMoneyAccountId] = useState('');
  const [confirming, setConfirming] = useState(false);
  // MU-01 (review on #1070): a preview confirmed in one currency is never posted after the books switch currency
  const [confirmCurrency, setConfirmCurrency] = useState(workspace?.currency);
  if (confirmCurrency !== workspace?.currency) {
    setConfirmCurrency(workspace?.currency);
    setConfirming(false);
  }
  const workspaceId = workspace?.id;
  // Search runs server-side after a short pause; the browser's own results are already on screen.
  // The query travels only to this app's own endpoint, never to an outside company.
  useEffect(() => {
    if (!isOpen || !workspaceId || query.trim().length < 2) {
      setServerAnswer(null);
      setServerLoading(false);
      return;
    }
    setServerAnswer(null);
    setServerLoading(true);
    let active = true;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      void runServerSearch(workspaceId, query, controller.signal)
        .then(answer => { if (active) { setServerAnswer(answer); setServerLoading(false); } })
        .catch(() => { if (active) { setServerAnswer(null); setServerLoading(false); } });
    }, 140);
    return () => { active = false; clearTimeout(timer); controller.abort(); };
  }, [isOpen, workspaceId, query]);
  const [rules] = useBankRules(workspaceId, isOpen);
  const historyIncomplete = useLedgerStore(s => isCollectionCapped(s.truncatedCollections, 'transactions'));
  const plan = useMemo(() => {
    if (parsedIntent.type !== 'transaction') return null;
    return planTypedEntry({
      text: query, amountCents: parsedIntent.amountCents || 0, isExpense: parsedIntent.action === 'expense',
      description: parsedIntent.description || '', parsedPayee: parsedIntent.payee, accounts: ledger.accounts, rules,
      history: ledger.transactions, nodes: dimensionNodes || [], labelNames: Object.fromEntries((workspace?.dimensions || []).map(d => [d.id, d.name])),
      currency: booksCurrency, format: cents => formatCurrency(cents, booksCurrency), chosenAccountId, chosenMoneyAccountId,
      date: parsedIntent.dateStr || getLocalDateISO(), historyIncomplete,
    });
  }, [parsedIntent, query, ledger.accounts, ledger.transactions, historyIncomplete, rules, dimensionNodes, workspace, booksCurrency, chosenAccountId, chosenMoneyAccountId]);
  const typedAccounts = ledger.accounts.filter(a => !a.isArchived && fitsTypedEntry(a, plan?.isExpense ?? true));

  const handleExecuteIntent = async () => {
    if (!parsedIntent || parsedIntent.type === 'unknown' || executingRef.current) return;
    if (role === 'viewer' && parsedIntent.type !== 'query') return;
    const entryPlan = plan;
    if (parsedIntent.type === 'transaction') {
      if (!entryPlan || entryPlan.question || !entryPlan.accountId || !entryPlan.cashAccountId) { toast.error(entryPlan?.question || words('commandPalette.chooseAccountFirst')); return; }
      if (!confirming) { setConfirming(true); return; } // first Enter shows the line to confirm
    }
    executingRef.current = true;
    setIsExecuting(true);
    try {
      if (parsedIntent.type === 'transaction' && entryPlan?.accountId && entryPlan.cashAccountId) {
        const { amountCents, isExpense } = entryPlan;
        const labels = Object.keys(entryPlan.labels).length ? entryPlan.labels : undefined;
        await handleQuickAdd({
          date: parsedIntent.dateStr || getLocalDateISO(),
          description: entryPlan.description,
          ...(entryPlan.payee ? { payee: entryPlan.payee } : {}),
          totalAmountCents: amountCents,
          ...(labels ? { dimensions: labels } : {}),
          lines: [
            {
              accountId: entryPlan.accountId,
              accountName: entryPlan.accountName,
              amountCents: isExpense ? amountCents : -amountCents,
              description: entryPlan.description,
              ...(labels ? { dimensions: labels } : {}),
            },
            {
              accountId: entryPlan.cashAccountId,
              accountName: entryPlan.cashAccountName,
              amountCents: isExpense ? -amountCents : amountCents,
              description: 'Payment settlement'
            }
          ]
        });
        setQuery(''); setConfirming(false); setChosenAccountId(''); setChosenMoneyAccountId('');
      } else if (parsedIntent.type === 'project' && parsedIntent.projectName) {
        await addEntity('projects', {
          name: parsedIntent.projectName,
          status: 'active',
          type: 'general',
          budgetCents: 0,
          dimensions: ['project'],
          description: 'Created via Omnibox Command'
        }, words('commandPalette.createdProject', { projectName: parsedIntent.projectName }));
        setQuery('');
      } else if (parsedIntent.type === 'query' && parsedIntent.queryText) {
        useUIStore.getState().setFilterCriteria({ searchTerm: parsedIntent.queryText });
        useUIStore.getState().setActiveTab('transactions');
        toast.info(words('commandPalette.filteredLedger', { queryText: parsedIntent.queryText }));
        setQuery('');
      }
    } finally {
      executingRef.current = false;
      setIsExecuting(false);
    }
    closePalette();
  };

  const developerMode = useUIStore(state => state.developerMode);
  const isAdmin = useAuthStore(state => state.isAdmin);
  // BB-07: modules turned off are not offered
  const modules = useAuthStore(s => s.getCurrentWorkspace()?.modules);
  const workspaces = useAuthStore(s => s.workspaces);
  const currentWorkspaceId = useAuthStore(s => s.currentWorkspaceId);
  const switcherUid = useAuthStore(s => s.user?.uid || '');
  const ft = useArea(featureSearch);
  const tKey = useCallback((id: string, values?: Record<string, string | number>) => words(id as Parameters<typeof words>[0], values), [words]);
  const catalog = featureCatalog({ language, developerMode, modules, isOwner: isAdmin, role });

  // Map commands to the currently active UI language
  const localizedCommands = React.useMemo(() => {
    // A viewer cannot post or create, so the quick-entry write command is not offered.
    const base = SYSTEM_COMMANDS.filter(cmd => !(role === 'viewer' && cmd.id === 'quick-entry')).map(cmd => ({
      id: cmd.id,
      type: 'command',
      label: (cmd.label as Record<string, string>)[language] || cmd.label['en'],
      category: cmd.category,
      actionId: cmd.actionId,
      payload: cmd.payload,
      icon: <ArrowRight aria-hidden="true" size={16} />
    }));
    
    const lenses = ANALYTICAL_LENSES_REGISTRY.map((lens) => ({
      id: `lens-${lens.id}`,
      type: 'command',
      label: words('commandPalette.open', { label: (lens.label && (lens.label as Record<string, string>)[language]) || (lens.label && lens.label['en']) || (lens as typeof lens & { name?: string }).name || lens.id }),
      category: words('commandPalette.calculatorsAnalytics'),
      actionId: 'switch-tab',
      payload: { tab: 'intelligence', channel: lens.id },
      icon: <ArrowRight aria-hidden="true" size={16} />
    }));
    
    // Note: these are navigation and utility actions, not the manifest's API commands — the palette
    // never lists `invoice.create`, and a role filter here would key on ids that do not exist in the
    // manifest. The role filter lives where commands are actually listed and run: the API hub sandbox
    // and `useCommand`, both of which read `paletteRoleFilter`.
    return [...base, ...lenses];
  }, [language, words, role]);

  // Deep Omnisearch across the entire business model. A sentence such as "show repairs" searches with its
  // words, not with the command word; the words may be spread over the fields a person sees.
  const searchText = parsedIntent.type === 'query' && parsedIntent.queryText ? parsedIntent.queryText : query;
  // Build each entry's and line's searchable text once; typing then only runs includes.
  const transactionSearchIndex = useMemo(() => {
    const accounts = ledger.accounts;
    return ledger.transactions.filter(isPostable).map(t => {
      const absAmount = baseAbsoluteTotal(t, booksCurrency);
      const text = normalizeSearchText([t.description, ...(t.tags ?? []), whoOf(t), t.payee, t.id].filter(Boolean).join(' '));
      const lines = t.lines.map(line => {
        const accName = resolveAccountName(accounts, line.accountId, line.accountName);
        return {
          line,
          accName,
          absAmount: Math.abs(lineAmount(line, t, booksCurrency)),
          text: normalizeSearchText([line.description, accName, ...(line.tags ?? [])].filter(Boolean).join(' ')),
        };
      });
      return { t, absAmount, text, lines };
    });
  }, [ledger.transactions, ledger.accounts, whoOf, booksCurrency]);

  const dataResults = useMemo(() => {
    if (!query || query.length < 2) return [];
    
    // `property:house-1 gas`: the label asked for, and the other words, as the entries' own search box reads them
    const { asks, rest } = readLabelAsks(normalizeSearchText(searchText), labelCatalog.dimensions);
    const results: PaletteResult[] = [];
    const searchTerms = readSearchTerms(rest);
    if (searchTerms.length === 0 && asks.length === 0) return [];

    // Helper to check if all search terms match a string
    const match = (str?: string) => {
      if (!str) return false;
      const lower = normalizeSearchText(str);
      return searchTerms.every(term => lower.includes(term));
    };
    const wantsAmount = searchTerms.some(term => /\d/.test(term));
    const matchIndexed = (text: string, amount: number) => {
      const haystack = wantsAmount ? `${text} ${normalizeSearchText(formatCurrency(amount, booksCurrency))}` : text;
      return Boolean(haystack) && searchTerms.every(term => haystack.includes(term));
    };

    // Helper to check array of tags
    const matchArray = (arr?: string[]) => {
      if (!arr) return false;
      const str = arr.join(' ').toLowerCase();
      return searchTerms.every(term => str.includes(term));
    };

    const dimensionNodes: DimensionNode[] = useLedgerStore.getState().dimensionNodes || [];
    
    // #1319 LAB-1, 2: an entry is found by its labels, the values above them and its split shares (labelSearch.ts)
    const labelSearch = createLabelSearch(dimensionNodes);
    const labelled = (entry: Pick<Transaction, 'lines'>) => searchTerms.length > 0 && searchTerms.every(term => labelSearch.finds(entry, term));

    // 1. Transactions
    transactionSearchIndex.forEach(({ t, absAmount, text, lines }) => {
      if (asks.length && !labelSearch.meets(t, asks)) return;
      
      if (matchIndexed(text, absAmount)) {
        results.push({
          id: `tx-${t.id}`,
          type: 'data',
          label: `${t.description || words('commandPalette.kind.transaction')} - ${formatCurrency(absAmount, booksCurrency)}`,
          category: `${words('commandPalette.kind.transaction')} • ${formatDate(t.date)} ${t.tags ? '• ' + t.tags.join(', ') : ''}`,
          actionId: 'switch-tab',
          record: { type: 'transaction', id: t.id },
              payload: { tab: 'transactions', id: t.id },
          icon: <DollarSign aria-hidden="true" size={16} className="text-[var(--pos)] shrink-0" />
        });
      } else {
        // Search inside lines
        for (const { line, accName, absAmount: lineAbs, text: lineText } of lines) {
          if (matchIndexed(lineText, lineAbs) || labelled({ ...t, lines: [line] })) {
            results.push({
              id: `tx-line-${t.id}-${line.accountId}`,
              type: 'data',
              label: words('commandPalette.in', { description: line.description || t.description, accName }),
              category: `${words('commandPalette.kind.transactionLine')} • ${formatCurrency(lineAbs, booksCurrency)} ${line.tags ? '• ' + line.tags.join(', ') : ''}`,
              actionId: 'switch-tab',
              record: { type: 'transaction', id: t.id },
              payload: { tab: 'transactions', id: t.id },
              icon: <FileText aria-hidden="true" size={16} className="text-[var(--brass-text)] shrink-0" />
            });
            break; // Don't duplicate if multiple lines match
          }
        }
      }
    });

    // only entries carry labels: a search for one has no other answers
    if (asks.length) return results.slice(0, 50);

    // 1.5. Dimension Nodes
    dimensionNodes.forEach((node: DimensionNode) => {
      if (match(node.id) || match(node.description) || matchArray(node.aliases)) {
        results.push({
          id: `dim-${node.id}`,
          type: 'data',
          label: `${node.id.toUpperCase()}: ${node.description}`,
          category: words('commandPalette.dimensionNode', { dimensionId: node.dimensionId }),
          actionId: 'switch-tab',
          payload: { tab: 'intelligence' },
          icon: <FolderPlus aria-hidden="true" size={16} className="text-[var(--brass-text)] shrink-0" />
        });
      }
    });

    // 2. Projects / Units
    ledger.projects.forEach(p => {
      if (match(p.name) || match(p.description)) {
        results.push({
          id: `proj-${p.id}`,
          type: 'data',
          label: p.name,
          category: words('commandPalette.projectUnit', { status: p.status }),
          actionId: 'switch-tab',
          payload: { tab: 'projects', id: p.id },
          icon: <FolderKanban aria-hidden="true" size={16} className="text-[var(--brass-text)] shrink-0" />
        });
      }
    });

    // 3. Customers
    ledger.customers.forEach(c => {
      if (match(c.name) || match(c.email) || matchArray(c.tags) || match((c as typeof c & { group?: string }).group)) {
        results.push({
          id: `cust-${c.id}`,
          type: 'data',
          label: c.name,
          category: `${words('commandPalette.kind.customer')} ${(c as typeof c & { group?: string }).group ? '• ' + (c as typeof c & { group?: string }).group : ''}`,
          actionId: 'switch-tab',
          payload: { tab: 'sales', id: c.id },
          icon: <User aria-hidden="true" size={16} className="text-[var(--warn)] shrink-0" />
        });
      }
    });

    // 4. Vendors
    ledger.vendors.forEach(v => {
      if (match(v.name) || match(v.email) || matchArray(v.tags) || match((v as typeof v & { group?: string }).group)) {
        results.push({
          id: `vend-${v.id}`,
          type: 'data',
          label: v.name,
          category: words('commandPalette.vendor', { value: (v as typeof v & { group?: string }).group ? '• ' + (v as typeof v & { group?: string }).group : '' }),
          actionId: 'switch-tab',
          payload: { tab: 'purchases', id: v.id },
          icon: <Building aria-hidden="true" size={16} className="text-[var(--neg)] shrink-0" />
        });
      }
    });

    // 5. Accounts
    ledger.accounts.forEach(a => {
      if (match(a.name) || match(a.code) || match(a.category)) {
        results.push({
          id: `acc-${a.id}`,
          type: 'data',
          label: `${a.code ? a.code + ' - ' : ''}${a.name}`,
          category: `${words('commandPalette.kind.account')} • ${words(`commandPalette.accountType.${a.type}`)} ${a.category ? '• ' + a.category : ''}`,
          actionId: 'switch-tab',
          record: { type: 'account', id: a.id },
          payload: { tab: 'ledger', accountId: a.id },
          icon: <Tags aria-hidden="true" size={16} className="text-[var(--brass-text)] shrink-0" />
        });
      }
    });

    // 6. Invoices: found by the name written on them and by the customer's name today, which is the one shown
    const named = (people: ReadonlyArray<{ id: string; name?: string }> | undefined) => new Map((people ?? []).map(p => [p.id, p.name]));
    const customerNames = named(ledger.customers), vendorNames = named(ledger.vendors);
    ledger.invoices?.forEach(i => {
      const customerName = customerNames.get(i.customerId ?? '') || i.customerName || '';
      if (match(i.number) || match(customerName) || match(i.customerName) || match(i.status)) {
        results.push({
          id: `inv-${i.id}`,
          type: 'data',
          label: words('commandPalette.invoice', { number: i.number || words('commandPalette.draft'), amount: formatCurrency(i.amountCents, i.currency) }),
          category: words('commandPalette.invoice2', { customerName, number: String(i.number) }),
          actionId: 'switch-tab',
          record: { type: 'invoice', id: i.id },
          payload: { tab: 'sales', id: i.id },
          icon: <FileText aria-hidden="true" size={16} className="text-[var(--pos)] shrink-0" />
        });
      }
    });

    // 7. Bills
    ledger.bills?.forEach(b => {
      const vendorName = vendorNames.get(b.vendorId ?? '') || b.vendorName || '';
      if (match(b.number) || match(vendorName) || match(b.vendorName) || match(b.status)) {
        results.push({
          id: `bill-${b.id}`,
          type: 'data',
          label: words('commandPalette.bill', { number: b.number || words('commandPalette.draft'), amount: formatCurrency(b.amountCents, b.currency) }),
          category: words('commandPalette.bill2', { vendorName, number: String(b.number) }),
          actionId: 'switch-tab',
          record: { type: 'bill', id: b.id },
          payload: { tab: 'purchases', id: b.id },
          icon: <FileText aria-hidden="true" size={16} className="text-[var(--neg)] shrink-0" />
        });
      }
    });

    // 8. Inventory Items
    ledger.inventory?.forEach(item => {
      if (match(item.name) || match(item.sku) || match(item.category)) {
        results.push({
          id: `item-${item.id}`,
          type: 'data',
          label: `${item.name}${item.sku ? ` (${item.sku})` : ''}`,
          category: words('commandPalette.item', { category: item.category || 'Inventory' }),
          actionId: 'switch-tab',
          record: { type: 'item', id: item.id },
          payload: { tab: 'inventory', id: item.id },
          icon: <Tags aria-hidden="true" size={16} className="text-[var(--pos)] shrink-0" />
        });
      }
    });

    return results.slice(0, 50); // Limit to top 50 results
  }, [query, searchText, transactionSearchIndex, labelCatalog, ledger.projects, ledger.customers, ledger.vendors, ledger.accounts, ledger.invoices, ledger.bills, ledger.inventory, booksCurrency, words]);

  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (e.key === 'k' && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        if (isOpen) {
          closePalette();
        } else {
          onAction?.('open-command-palette');
        }
      }
      if (e.key === 'Escape' && isOpen) {
        closePalette();
      }
    };
    document.addEventListener('keydown', down);
    return () => document.removeEventListener('keydown', down);
  }, [isOpen, closePalette, onAction]);

  useEffect(() => {
    if (!isOpen) {
      setSafeTimeout(() => {
        // EU-B6 (Codex on #1122): a closed draft's account choices never carry over to the next entry
        setQuery('');
        setChosenAccountId('');
        setChosenMoneyAccountId('');
        setConfirming(false);
        setIsExecuting(false);
        setShowAll(false);
        setServerAnswer(null);
        setServerLoading(false);
      }, 0);
    }
  }, [isOpen, setSafeTimeout]);

  const filteredCommands = query
    ? localizedCommands.filter((command) =>
        normalizeSearchText(command.label).includes(normalizeSearchText(query))
      )
    : localizedCommands;

  const recentResults: PaletteResult[] = query.trim() ? [] : recentRecords.map(record => ({ id: `recent-${record.type}-${record.id}`, type: 'recent', label: recentRecordLabel(record, ledger), category: words('commandPalette.recentItems'), record, icon: <FileText aria-hidden="true" size={16} /> }));

const pageResults: PaletteResult[] = useMemo(() => {
    if (query.trim().length < 2) return [];
    return searchFeatures(query, catalog, { language, limit: 12 }).map(result => {
      const entry = result.entry;
      const name = entry.labels[language] || entry.labels.en || entry.id;
      const category = entry.disabledModuleId ? words('commandPalette.modulesTurnSettings') : featureAreaLabel(entry.area, language);
      const icon = <ArrowRight aria-hidden="true" size={16} />;
      if (entry.actionId && entry.availability === 'available') {
        return { id: `feature-${entry.id}`, type: 'feature-action', label: entry.kind === 'page' ? words('commandPalette.go', { label: name }) : name, category, actionId: entry.actionId, payload: entry, icon };
      }
      if (entry.availability === 'available' && entry.page) {
        const setting = entry.kind === 'page' && entry.page.tab === 'settings';
        return { id: `page-${entry.id}`, type: setting ? 'setting' : 'page', label: words('commandPalette.go', { label: name }), category, payload: entry.page, icon };
      }
      const note = entry.availability === 'module-off' ? '' : entry.availability === 'permission-limited' ? ` · ${ft('search.permissionLimited')}` : ` · ${ft('search.developerOnly')}`;
      return { id: `feature-${entry.id}`, type: 'feature-guidance', label: `${name}${note}`, category: entry.disabledModuleId ? words('commandPalette.modulesTurnSettings') : featureAreaLabel(entry.area, language), payload: entry, icon };
    });
  }, [catalog, query, language, ft, words]);

  // K-34: "Switch to …" for the workspaces the person belongs to
  const workspaceResults: PaletteResult[] = useMemo(() => (query.trim().length < 1 || workspaces.length < 2 ? [] : switcherRows(workspaces, { uid: switcherUid, query, recent: recentWorkspaceIds(), currentId: currentWorkspaceId })
    .filter(w => !w.current).slice(0, 5).map(w => ({
      id: `workspace-${w.id}`, type: 'workspace', label: words('commandPalette.switch', { name: w.name }), category: words('workspaceSwitcher.workspaces'), payload: w.id, icon: <ArrowRight aria-hidden="true" size={16} />,
    }))), [query, workspaces, switcherUid, currentWorkspaceId, words]);

  const termsForMarks = useMemo(() => {
    const parsed = parseSearchQuery(query);
    return [...new Set([...parsed.textTerms, ...parsed.numbers.map(number => number.raw), ...(serverAnswer?.terms || [])])];
  }, [query, serverAnswer]);

  const figureResults: PaletteResult[] = useMemo(() => {
    if (query.trim().length < 3) return [];
    const figure = figureQuestion(query, language);
    if (!figure) return [];
    return [{
      id: `figure-${figure.report}-${figure.startDate}-${figure.endDate}`,
      type: 'figure',
      label: tKey('search.figureLabel', { report: figure.reportTitle, period: figure.periodLabel }),
      category: figure.periodLabel,
      payload: { sub: figure.report, startDate: figure.startDate, endDate: figure.endDate },
      icon: <Activity aria-hidden="true" size={16} />,
    }];
  }, [query, language, tKey]);

  const helpResults: PaletteResult[] = useMemo(() => {
    if (query.trim().length < 2) return [];
    return searchHelp(query, language).map(result => ({
      id: result.id,
      type: 'help',
      label: result.title,
      category: tKey('search.helpHint'),
      payload: { articleId: result.articleId, query: result.helpQuery },
      icon: <BookOpen aria-hidden="true" size={16} />,
    }));
  }, [query, language, tKey]);

  const serverResults: PaletteResult[] = useMemo(() => {
    if (!serverAnswer || query.trim().length < 2) return [];
    return serverAnswer.hits.map(hit => {
      const typeKey = `search.type.${hit.type}`;
      const typeRaw = tKey(typeKey);
      const typeLabel = typeRaw === typeKey ? hit.type : typeRaw;
      const fieldKey = `search.field.${hit.field}`;
      const fieldRaw = tKey(fieldKey);
      const fieldLabel = fieldRaw === fieldKey ? hit.field : fieldRaw;
      const lineText = hit.line ? tKey('search.line', { line: hit.line }) : '';
      const whereField = hit.field === 'line' && hit.line ? lineText : `${fieldLabel}${lineText ? ` · ${lineText}` : ''}`;
      const recordType = hit.nav.recordType as RecordRef['type'] | undefined;
      const record = recordType ? { type: recordType, id: hit.id } : undefined;
      return {
        id: `record-${hit.collection}-${hit.id}`,
        type: 'record',
        label: hit.title,
        category: tKey('search.where', { type: typeLabel, field: whereField }),
        snippet: hit.snippet,
        ...(hit.mark ? { mark: hit.mark } : {}),
        terms: termsForMarks,
        ...(record ? { record } : {}),
        ...(record ? { recordKey: `${record.type}:${record.id}` } : { nav: hit.nav, payload: hit.nav, actionId: 'switch-tab' }),
        icon: <FileText aria-hidden="true" size={16} />,
      };
    });
  }, [serverAnswer, query, termsForMarks, tKey]);

  const exactResults: PaletteResult[] = exactMatches.map(found => numberedResult(found, booksCurrency));
  const serverRecordKeys = new Set(serverResults.map(result => result.recordKey).filter(Boolean));
  const otherResults = (exactResults.length ? dataResults.filter(r => !exactResults.some(e => e.record?.type === r.record?.type && e.record?.id === r.record?.id)) : dataResults)
    .filter(r => !r.record || !serverRecordKeys.has(`${r.record.type}:${r.record.id}`));
  const combinedResults: PaletteResult[] = [...figureResults, ...exactResults, ...serverResults, ...otherResults, ...recentResults, ...workspaceResults, ...pageResults, ...helpResults, ...filteredCommands];
  const groupedResults = groupPaletteResults(combinedResults);
  const groupLabel = (label: string) => {
    if (label === 'Your records') return tKey('search.group.records');
    if (label === 'Settings') return tKey('search.group.settings');
    if (label === 'Help') return tKey('search.group.help');
    if (label === 'Reports') return tKey('search.group.reports');
    if (label === 'Pages') return tKey('search.group.pages');
    return label;
  };
  const groupOf = (item: PaletteResult): SearchResultGroup => {
    if (item.type === 'figure') return 'reports';
    if (item.type === 'record' || item.type === 'data' || item.type === 'recent') return 'records';
    if (item.type === 'setting') return 'settings';
    if (item.type === 'help') return 'help';
    if (item.type === 'page' || item.type === 'feature-guidance') return 'pages';
    if (item.type === 'command' || item.type === 'feature-action') return 'commands';
    return 'other';
  };

  const handleSelect = async (item: PaletteResult) => {
    // go to any page, report or settings tab (BB-09); no artificial wait before acting
    if (item.type === 'workspace') {
      rememberWorkspace(String(item.payload));
      useAuthStore.getState().setCurrentWorkspaceId(String(item.payload));
      setQuery('');
      closePalette();
      return;
    }
    if (item.type === 'figure') {
      const report = item.payload as { sub: string; startDate: string; endDate: string };
      useUIStore.getState().openReportPeriod(report.sub, report.startDate, report.endDate);
      setQuery('');
      closePalette();
      return;
    }
    if (item.type === 'help') {
      useUIStore.getState().openHelpFocus(item.payload as { articleId?: string; query: string });
      setQuery('');
      closePalette();
      return;
    }
    if (item.type === 'page' || item.type === 'setting') {
      useUIStore.getState().goToPage(item.payload as PinnedPage);
      setQuery('');
      closePalette();
      return;
    }
    if (item.type === 'record' && !item.record && item.nav?.tab) {
      useUIStore.getState().goToPage({ tab: item.nav.tab, ...(item.nav.sub ? { sub: item.nav.sub } : {}) });
      setQuery('');
      closePalette();
      return;
    }
    if (item.type === 'feature-guidance') {
      const guidance = guidanceFor(item.payload as import('../../lib/featureSearch').FeatureEntry);
      if (guidance) useUIStore.getState().goToPage(guidance);
      setQuery('');
      closePalette();
      return;
    }
    if (item.type === 'feature-action') {
      const entry = item.payload as import('../../lib/featureSearch').FeatureEntry;
      if (canUseFeature(entry, { modules, isOwner: isAdmin, developerMode, role }, moduleOfTab, isModuleOn) && entry.actionId && runFeatureAction(entry.actionId)) {
        setQuery('');
        closePalette();
        return;
      }
      const guidance = guidanceFor(entry);
      if (guidance) useUIStore.getState().goToPage(guidance);
      setQuery('');
      closePalette();
      return;
    }
    setIsExecuting(true);

    // Core Application Action Mappings
    if (item.record) {
      useUIStore.getState().openRecord(item.record);
    } else if (onAction && item.actionId) {
      onAction(item.actionId, item.payload);
    }
    toast.success(words('commandPalette.opened', { label: item.label }));
    setIsExecuting(false);
    closePalette();
  };

  if (showAll && isOpen) {
    const pageItems: SearchPageItem[] = combinedResults.map(item => ({
      id: item.id,
      group: groupOf(item),
      label: item.label,
      category: item.category,
      ...(item.snippet ? { snippet: item.snippet } : {}),
      ...(item.mark ? { mark: item.mark } : {}),
      ...(item.terms ? { terms: item.terms } : {}),
      icon: item.icon,
      onSelect: () => { setShowAll(false); void handleSelect(item); },
    }));
    return (
      <SearchResultsPage
        query={query}
        onQueryChange={value => { setQuery(value); setConfirming(false); setChosenAccountId(''); setChosenMoneyAccountId(''); }}
        items={pageItems}
        loading={serverLoading}
        onBack={() => setShowAll(false)}
        onClose={() => { setShowAll(false); setQuery(''); closePalette(); }}
        onAskFlo={text => { useUIStore.getState().askFlo(text); setShowAll(false); setQuery(''); closePalette(); }}
      />
    );
  }

  return (
    <AnimatePresence>
      {isOpen && (
        <>
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-[200] bg-[var(--surface)]/40 backdrop-blur-sm"
            onClick={closePalette}
          />
          <motion.div
            {...dialogProps}
            initial={{ opacity: 0, scale: 0.95, y: -20 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.95, y: -20 }}
            className="fixed z-[201] top-[10%] inset-x-0 mx-auto w-full max-w-3xl bg-[var(--surface)] rounded-xl shadow-2xl overflow-hidden border border-[var(--line)]"
          >
            <h2 id={titleId} className="sr-only">{words('commandPalette.commandPalette')}</h2>
            <div className="flex items-center px-6 py-5 border-b border-[var(--line)]">
              <Search aria-hidden="true" className="text-[var(--brass-text)] me-4" size={24} />
              <input aria-label={words('commandPalette.searchCommandsEnterTransaction')}
                ref={focusOnMount}
                className="input-field flex-1 bg-transparent border-none outline-none text-[var(--text)] placeholder:text-[var(--faint)] text-xl font-medium"
                placeholder={words('commandPalette.type40GasCashPaid', { amount: typedAmountText(40, booksCurrency) })}
                value={query}
                onChange={(e) => { setQuery(e.target.value); setConfirming(false); setChosenAccountId(''); setChosenMoneyAccountId(''); }}
                onKeyDown={(e) => {
                  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                    const buttons = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-palette-result]'));
                    if (!buttons.length) return;
                    e.preventDefault();
                    (e.key === 'ArrowDown' ? buttons[0] : buttons[buttons.length - 1])?.focus();
                    return;
                  }
                  if (e.key === 'Enter' && exactResults.length) {
                    e.preventDefault();
                    inBackground(handleSelect(exactResults[0]));
                  } else if (e.key === 'Enter' && parsedIntent.type !== 'unknown') {
                    e.preventDefault();
                    inBackground(handleExecuteIntent());
                  }
                }}
                disabled={isExecuting}
              />
              <div className="px-2 py-1 bg-[var(--surface)] text-[var(--muted)] rounded text-xs font-mono uppercase tracking-widest hidden sm:block">
                {words('commandPalette.escClose')}
              </div>
            </div>
            
            <div role="region" aria-label={words('commandPalette.results')} tabIndex={0}
              onKeyDown={e => {
                if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
                const buttons = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('[data-palette-result]'));
                if (!buttons.length) return;
                e.preventDefault();
                const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
                const next = e.key === 'ArrowDown' ? (at + 1) % buttons.length : (at <= 0 ? buttons.length - 1 : at - 1);
                buttons[next]?.focus();
              }}
              className="max-h-[60dvh] overflow-y-auto bg-[var(--ink)]">
              {parsedIntent.type !== 'unknown' && (
                <div className="p-3 bg-[var(--brass-soft)] border-b border-[var(--brass-line)]">
                  <button
                    onClick={handleExecuteIntent}
                    disabled={isExecuting}
                    aria-busy={isExecuting || undefined}
                    className="w-full flex items-center justify-between p-4 bg-[var(--brass)] hover:bg-[var(--brass-hover)] text-[var(--on-brass)] rounded-xl transition-all shadow-md group text-start cursor-pointer disabled:opacity-50"
                   aria-label={words('commandPalette.instantCommandExecutionPressEnter')}>
                    <div className="flex items-center gap-3">
                      <div className="p-2.5 bg-[var(--on-brass)]/20 rounded-xl">
                        {parsedIntent.type === 'project' ? <FolderPlus aria-hidden="true" size={20} /> : <Zap aria-hidden="true" size={20} />}
                      </div>
                      <div>
                        <p className="text-sm font-bold tracking-wide uppercase text-[var(--on-brass)]">{words('commandPalette.instantCommandExecutionPressEnter2')}</p>
                        <p className="text-base font-semibold" data-testid="typed-entry-preview">{plan ? plan.preview : parsedIntent.displaySummary}</p>
                        {plan && (plan.because || plan.question || plan.unknownLabels.length > 0) && (
                          <p className="text-xs text-[var(--on-brass)]">{plan.question || `${plan.because}${plan.cashBecause ? ` · ${plan.cashAccountName}: ${plan.cashBecause}` : ''}${plan.unknownLabels.length ? ` · ${words('commandPalette.noLabelValue', { names: plan.unknownLabels.join('", "') })}` : ''}${confirming ? words('commandPalette.pressEnterPost') : ''}`}</p>
                        )}
                      </div>
                    </div>
                    <div className="flex items-center gap-2 text-xs font-bold bg-[var(--on-brass)]/20 px-3 py-1.5 rounded-lg group-hover:bg-[var(--on-brass)]/30 transition-colors">
                      <span>{isExecuting ? words('commandPalette.running') : plan ? confirming ? words('commandPalette.confirm') : words('commandPalette.check') : words('commandPalette.execute')}</span>
                      <ArrowRight aria-hidden="true" size={14} className="rtl:rotate-180" />
                    </div>
                  </button>
                  {/* a chooser stays while its choice is in use, so a wrong pick can be changed before posting */}
                  {plan && (!plan.accountId || chosenAccountId) && plan.amountCents > 0 && (
                    <label className="mt-2 flex items-center gap-2 text-sm text-[var(--brass-text)]">
                      {words('commandPalette.account')}
                      <select aria-label={words('commandPalette.accountTypedEntry')} value={chosenAccountId} onChange={e => { setChosenAccountId(e.target.value); setConfirming(false); }}
                        className="input-field flex-1 rounded-lg border border-[var(--brass-line)] bg-[var(--panel)] px-2 py-1.5">
                        <option value="">{words('commandPalette.choose')}</option>
                        {typedAccounts.map(a => <option key={a.id} value={a.id}>{a.code ? `${a.code} ` : ''}{a.name}</option>)}
                      </select>
                    </label>
                  )}
                  {/* shown whenever there is more than one place the money could be, set to the one chosen for it, so any pick can be changed */}
                  {plan && plan.amountCents > 0 && (plan.moneyAccounts.length > 1 || (!plan.cashAccountId && plan.moneyAccounts.length > 0)) && (
                    <label className="mt-2 flex items-center gap-2 text-sm text-[var(--brass-text)]">
                      {plan.isExpense ? words('commandPalette.paidFrom') : words('commandPalette.paidInto')}
                      <select aria-label={words('commandPalette.bankCashCardAccountTyped')} value={chosenMoneyAccountId || plan.cashAccountId || ''} onChange={e => { setChosenMoneyAccountId(e.target.value); setConfirming(false); }}
                        className="input-field flex-1 rounded-lg border border-[var(--brass-line)] bg-[var(--panel)] px-2 py-1.5">
                        <option value="">{words('commandPalette.choose')}</option>
                        {plan.moneyAccounts.map(a => <option key={a.id} value={a.id}>{a.code ? `${a.code} ` : ''}{a.name}</option>)}
                      </select>
                    </label>
                  )}
                </div>
              )}

              {isExecuting ? (
                <div role="status" aria-live="polite" className="flex flex-col items-center justify-center p-16 text-[var(--muted)]">
                  <Loader2 aria-hidden="true" className="animate-spin mb-4" size={32} />
                  <p className="text-base font-medium">{words('commandPalette.navigatingUniverse')}</p>
                </div>
              ) : combinedResults.length > 0 ? (
                <div className="p-3 space-y-1">
                  {serverLoading && <p role="status" className="px-5 py-1 text-xs text-[var(--muted)]">{words('search.loading')}</p>}
                  {groupedResults.map(group => (
                    <section key={group.label} aria-label={groupLabel(group.label)}>
                      <h3 className="px-5 py-2 text-xs font-semibold uppercase tracking-wider text-[var(--muted)]">{groupLabel(group.label)}</h3>
                      {group.items.map(item => (
                    <button
                      key={item.id}
                      data-palette-result
                      onClick={() => handleSelect(item)}
                      className="w-full flex items-center justify-between px-5 py-4 hover:bg-[var(--surface)] hover:shadow-sm rounded-xl transition-all group text-start border border-transparent hover:border-[var(--line)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus)]"
                    >
                      <div className="flex items-center gap-4 min-w-0 flex-1 me-4">
                        <div className="p-2 bg-[var(--surface)] rounded-lg group-hover:bg-[var(--brass-soft)] group-hover:text-[var(--brass-text)] transition-colors shrink-0">
                          {item.icon}
                        </div>
                        <div className="min-w-0 flex-1">
                          <p className="text-base font-semibold text-[var(--text)] truncate">{item.type === 'recent' && item.record ? <RecentRecordName record={item.record} fallback={item.label} /> : <MarkedText text={item.label} marks={[...(item.terms || []), item.mark || '']} />}</p>
                          <p className="text-xs font-medium text-[var(--muted)] truncate">{item.category}</p>
                          {item.snippet && <p className="text-xs text-[var(--muted)] truncate"><MarkedText text={item.snippet} marks={[...(item.terms || []), item.mark || '']} /></p>}
                        </div>
                      </div>
                      <div className="opacity-100 md:opacity-0 md:group-hover:opacity-100 transition-opacity flex items-center shrink-0">
                         <span className="text-xs font-bold uppercase tracking-wider text-[var(--brass-text)] me-2 hidden sm:inline">{words('commandPalette.jump')}</span>
                         <ArrowRight aria-hidden="true" size={16} className="text-[var(--brass-text)] inline-block -translate-x-2 group-hover:translate-x-0 rtl:translate-x-0 rtl:rotate-180 transition-all shrink-0" />
                      </div>
                    </button>
                      ))}
                    </section>
                  ))}
                  {query.trim().length >= 2 && (
                    <div className="border-t border-[var(--line)] pt-2 text-center">
                      <button type="button" onClick={() => setShowAll(true)} className="btn-tonal min-h-11 px-4 text-sm font-semibold">
                        {words('search.seeAll')}
                      </button>
                    </div>
                  )}
                </div>
              ) : query.length > 0 ? (
                <div role="status" className="p-16 text-center text-[var(--muted)]">
                  <Tags aria-hidden="true" size={48} className="mx-auto mb-4 text-[var(--faint)]" />
                  <p className="text-lg font-bold text-[var(--text)]">{words('commandPalette.noResultsMatched')}</p>
                  <p className="text-sm font-medium mt-1">{words('commandPalette.trySearchingTagsUnitsCategories')}</p>
                  {serverLoading && <p className="mt-2 text-xs">{words('search.loading')}</p>}
                  <button type="button" onClick={() => { useUIStore.getState().askFlo(query); setQuery(''); closePalette(); }} className="btn-tonal mt-4 min-h-11 gap-2 px-4 text-sm font-semibold">
                    <Sparkles aria-hidden="true" size={16} />
                    {words('search.askFlo')}
                  </button>
                </div>
              ) : (
                 <div className="p-10 flex items-center justify-center opacity-50">
                    <p className="text-xs font-bold uppercase tracking-widest text-[var(--muted)] text-center max-w-sm">
                      {words('commandPalette.amountSearchMatrixActive')}<br/>{words('commandPalette.typeAnyTagLocationClass')}
                    </p>
                 </div>
              )}
            </div>
          </motion.div>
        </>
      )}
    </AnimatePresence>
  );
}

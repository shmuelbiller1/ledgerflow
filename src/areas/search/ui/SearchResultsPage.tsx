import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, Search, Sparkles, X } from 'lucide-react';
import { useArea } from '../../../locales/useArea';
import { searchWords as searchArea } from '../../../locales/areas/search';
import { useDialog } from '../../../hooks/useDialog';
import { highlightParts } from './searchHelpers';

export type SearchResultGroup = 'records' | 'pages' | 'settings' | 'help' | 'reports' | 'commands' | 'recent' | 'other';

export interface SearchPageItem {
  id: string;
  group: SearchResultGroup;
  label: string;
  category: string;
  snippet?: string;
  mark?: string;
  terms?: string[];
  icon?: React.ReactNode;
  onSelect: () => void;
}

interface Props {
  query: string;
  onQueryChange: (value: string) => void;
  items: SearchPageItem[];
  loading?: boolean;
  incomplete?: boolean;
  error?: boolean;
  onRetry?: () => void;
  onBack: () => void;
  onClose: () => void;
  onAskFlo: (query: string) => void;
}

const GROUP_ROWS: Record<SearchResultGroup, string> = {
  records: 'search.group.records',
  pages: 'search.group.pages',
  settings: 'search.group.settings',
  help: 'search.group.help',
  reports: 'search.group.reports',
  commands: 'search.group.commands',
  recent: 'commandPalette.recentItems',
  other: 'search.group.records',
};

const GROUP_ORDER: SearchResultGroup[] = ['reports', 'records', 'pages', 'settings', 'help', 'commands', 'recent', 'other'];

function markedParts(text: string, marks: string[], prefix: string) {
  let at = 0;
  return highlightParts(text, marks).map(part => {
    const key = `${prefix}-${at}`;
    at += part.text.length;
    return part.mark
      ? <mark key={key} className="rounded bg-[var(--brass-soft)] px-0.5 font-semibold text-[var(--text)] underline decoration-[var(--brass)] decoration-2 underline-offset-2">{part.text}</mark>
      : <React.Fragment key={key}>{part.text}</React.Fragment>;
  });
}

export default function SearchResultsPage({ query, onQueryChange, items, loading, incomplete, error, onRetry, onBack, onClose, onAskFlo }: Props) {
  const words = useArea(searchArea);
  const label = (key: string) => words(key as Parameters<typeof words>[0]);
  const { dialogProps, titleId } = useDialog(onClose);
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => { inputRef.current?.focus(); }, []);
  const [filter, setFilter] = useState<'all' | SearchResultGroup>('all');
  const counts = useMemo(() => {
    const map = new Map<string, number>();
    for (const item of items) map.set(item.group, (map.get(item.group) || 0) + 1);
    return map;
  }, [items]);
  const visible = filter === 'all' ? items : items.filter(item => item.group === filter);
  const groups = GROUP_ORDER
    .map(group => ({ group, items: visible.filter(item => item.group === group) }))
    .filter(section => section.items.length > 0);
  const filters: Array<'all' | SearchResultGroup> = ['all', ...GROUP_ORDER.filter(group => (counts.get(group) || 0) > 0)];

  const markWords = (item: SearchPageItem) => [item.mark || '', ...(item.terms || [])].filter(Boolean);
  return (
    <div {...dialogProps} className="fixed inset-0 z-[201] flex flex-col bg-[var(--surface)] text-[var(--text)]">
      <h2 id={titleId} className="sr-only">{words('search.pageTitle')}</h2>
      <header className="flex flex-wrap items-center gap-2 border-b border-[var(--line)] px-3 py-3 sm:px-6">
        <button type="button" onClick={onBack} className="btn-tonal min-h-11 gap-1.5 px-3 text-sm">
          <ArrowLeft size={16} aria-hidden="true" className="rtl:rotate-180" />
          {words('search.back')}
        </button>
        <div className="relative min-w-0 flex-1">
          <Search size={18} aria-hidden="true" className="pointer-events-none absolute start-3 top-1/2 -translate-y-1/2 text-[var(--muted)]" />
          <input
            ref={inputRef}
            aria-label={words('search.pageTitle')}
            value={query}
            onChange={e => { onQueryChange(e.target.value); setFilter('all'); }}
            className="input-field min-h-11 w-full rounded-lg py-2 pe-3 ps-10 text-base"
            placeholder={words('search.pageTitle')}
          />
        </div>
        <button type="button" onClick={onClose} aria-label={words('search.close')} className="btn-tonal min-h-11 min-w-11 px-3">
          <X size={18} aria-hidden="true" />
        </button>
      </header>

      <div className="flex flex-wrap items-center gap-2 border-b border-[var(--line)] px-3 py-2 sm:px-6" role="group" aria-label={words('search.filters')}>
        {filters.map(key => (
          <button
            key={key}
            type="button"
            aria-pressed={filter === key}
            onClick={() => setFilter(key)}
            className="option-state btn-tonal min-h-11 rounded-lg px-3 text-xs font-semibold"
          >
            {key === 'all' ? words('search.filter.all') : label(GROUP_ROWS[key])} ({key === 'all' ? items.length : counts.get(key) || 0})
          </button>
        ))}
        {loading && <span role="status" className="text-xs text-[var(--muted)]">{words('search.loading')}</span>}
      </div>

      <div className="flex-1 overflow-y-auto px-3 py-4 sm:px-6">
        {error && (
          <div role="alert" className="mx-auto mb-4 max-w-4xl rounded-xl border border-[var(--line)] bg-[var(--panel)] p-4 text-center">
            <p className="text-base font-bold text-[var(--text)]">{words('search.unavailable')}</p>
            {onRetry && (
              <button type="button" onClick={onRetry} className="btn-tonal mt-3 min-h-11 px-4 text-sm font-semibold">
                {words('search.tryAgain')}
              </button>
            )}
          </div>
        )}
        {incomplete && !error && (
          <p role="status" className="mx-auto mb-4 max-w-4xl rounded-xl border border-[var(--line)] bg-[var(--panel)] px-4 py-3 text-sm text-[var(--muted)]">
            {words('search.moreResultsAddWord')}
          </p>
        )}
        {groups.length > 0 ? (
          <div className="mx-auto max-w-4xl space-y-6">
            {groups.map(section => (
              <section key={section.group} aria-label={label(GROUP_ROWS[section.group])}>
                <h2 className="mb-2 text-xs font-bold uppercase tracking-wider text-[var(--muted)]">{label(GROUP_ROWS[section.group])}</h2>
                <ul className="space-y-2">
                  {section.items.map(item => (
                    <li key={item.id}>
                      <button
                        type="button"
                        onClick={item.onSelect}
                        className="btn-tonal flex min-h-11 w-full items-start justify-start gap-3 rounded-xl px-4 py-3 text-start whitespace-normal focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus)]"
                      >
                        {item.icon && <span className="mt-0.5 shrink-0">{item.icon}</span>}
                        <span className="min-w-0 flex-1">
                          <span className="block break-words text-base font-semibold text-[var(--text)]">
                            {markedParts(item.label, markWords(item), `${item.id}-label`)}
                          </span>
                          <span className="mt-0.5 block text-xs font-medium text-[var(--muted)]">{item.category}</span>
                          {item.snippet && (
                            <span className="mt-1 block break-words text-sm text-[var(--text)]">
                              {markedParts(item.snippet, markWords(item), `${item.id}-snippet`)}
                            </span>
                          )}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              </section>
            ))}
          </div>
        ) : error ? null : (
          <div role="status" className="mx-auto max-w-xl px-4 py-16 text-center text-[var(--muted)]">
            <Search size={40} aria-hidden="true" className="mx-auto mb-3 text-[var(--faint)]" />
            <p className="text-lg font-bold text-[var(--text)]">{words('search.noResultsFor', { query })}</p>
            <p className="mt-1 text-sm">{words('search.noResultsHint')}</p>
            <button type="button" onClick={() => onAskFlo(query)} className="btn-tonal mt-5 min-h-11 gap-2 px-4 text-sm font-semibold">
              <Sparkles size={16} aria-hidden="true" />
              {words('search.askFlo')}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

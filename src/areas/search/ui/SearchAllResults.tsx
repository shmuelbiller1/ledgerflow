import React from 'react';
import SearchResultsPage, { type SearchPageItem } from './SearchResultsPage';
import { paletteGroupOf } from './searchPaletteResults';

export interface SearchAllResultItem {
  id: string;
  type: string;
  label: string;
  category: string;
  snippet?: string;
  mark?: string;
  terms?: string[];
  icon?: React.ReactNode;
}

/** Full-screen results page: all groups, filters and the same select behavior as the palette. */
export default function SearchAllResults({ query, items, loading, incomplete, error, onRetry, onQueryChange, onBack, onClose, onAskFlo, onSelectItem }: {
  query: string;
  items: SearchAllResultItem[];
  loading: boolean;
  incomplete?: boolean;
  error?: boolean;
  onRetry?: () => void;
  onQueryChange: (value: string) => void;
  onBack: () => void;
  onClose: () => void;
  onAskFlo: (text: string) => void;
  onSelectItem: (item: SearchAllResultItem) => void;
}) {
  const pageItems: SearchPageItem[] = items.map(item => ({
    id: item.id,
    group: paletteGroupOf(item.type),
    label: item.label,
    category: item.category,
    ...(item.snippet ? { snippet: item.snippet } : {}),
    ...(item.mark ? { mark: item.mark } : {}),
    ...(item.terms ? { terms: item.terms } : {}),
    icon: item.icon,
    onSelect: () => onSelectItem(item),
  }));
  return (
    <SearchResultsPage
      query={query}
      onQueryChange={onQueryChange}
      items={pageItems}
      loading={loading}
      incomplete={incomplete}
      error={error}
      onRetry={onRetry}
      onBack={onBack}
      onClose={onClose}
      onAskFlo={onAskFlo}
    />
  );
}

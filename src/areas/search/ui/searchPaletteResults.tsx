import React from 'react';
import { Activity, BookOpen, FileText } from 'lucide-react';
import type { RecordRef } from '../../../lib/recordLinks';
import type { SearchResultGroup } from './SearchResultsPage';
import { figureQuestion, searchHelp, type ServerSearchAnswer } from './searchHelpers';

export function paletteGroupOf(type: string): SearchResultGroup {
  if (type === 'figure') return 'reports';
  if (type === 'record' || type === 'data' || type === 'recent') return 'records';
  if (type === 'setting') return 'settings';
  if (type === 'help') return 'help';
  if (type === 'page' || type === 'feature-guidance') return 'pages';
  if (type === 'command' || type === 'feature-action') return 'commands';
  return 'other';
}

export function paletteGroupLabel(label: string, tKey: (id: string) => string): string {
  if (label === 'Your records') return tKey('search.group.records');
  if (label === 'Settings') return tKey('search.group.settings');
  if (label === 'Help') return tKey('search.group.help');
  if (label === 'Reports') return tKey('search.group.reports');
  if (label === 'Pages') return tKey('search.group.pages');
  return label;
}

export interface SearchExtraResult {
  id: string;
  type: string;
  label: string;
  category: string;
  snippet?: string;
  mark?: string;
  terms?: string[];
  record?: RecordRef;
  recordKey?: string;
  nav?: { recordType?: string; tab?: string; sub?: string };
  payload?: unknown;
  actionId?: string;
  icon?: React.ReactNode;
}

type Translate = (id: string, values?: Record<string, string | number>) => string;

/** Result rows that come from help, report questions and the server search, before grouping. */
export function buildSearchExtras({ query, language, serverAnswer, terms, tKey }: {
  query: string;
  language: string;
  serverAnswer: ServerSearchAnswer | null;
  terms: string[];
  tKey: Translate;
}): { figureResults: SearchExtraResult[]; helpResults: SearchExtraResult[]; serverResults: SearchExtraResult[] } {
  const trimmed = query.trim();
  const figureResults: SearchExtraResult[] = [];
  if (trimmed.length >= 3) {
    const figure = figureQuestion(query, language);
    if (figure) {
      figureResults.push({
        id: `figure-${figure.report}-${figure.startDate}-${figure.endDate}`,
        type: 'figure',
        label: tKey('search.figureLabel', { report: figure.reportTitle, period: figure.periodLabel }),
        category: figure.periodLabel,
        payload: { sub: figure.report, startDate: figure.startDate, endDate: figure.endDate },
        icon: <Activity aria-hidden="true" size={16} />,
      });
    }
  }
  const helpResults: SearchExtraResult[] = trimmed.length >= 2
    ? searchHelp(query, language).map(result => ({
      id: result.id,
      type: 'help',
      label: result.title,
      category: tKey('search.helpHint'),
      payload: { articleId: result.articleId, query: result.helpQuery },
      icon: <BookOpen aria-hidden="true" size={16} />,
    }))
    : [];
  const serverResults: SearchExtraResult[] = !serverAnswer || trimmed.length < 2 ? [] : serverAnswer.hits.map(hit => {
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
      terms,
      ...(record ? { record } : {}),
      ...(record ? { recordKey: `${record.type}:${record.id}` } : { nav: hit.nav, payload: hit.nav, actionId: 'switch-tab' }),
      icon: <FileText aria-hidden="true" size={16} />,
    };
  });
  return { figureResults, helpResults, serverResults };
}

import type { LucideIcon } from 'lucide-react';
import { ArrowUpRight, BarChart3, BookOpen, CalendarDays, Landmark, Settings, ShoppingCart, Wallet } from 'lucide-react';
import { featureSearch } from '../locales/areas/featureSearch';

/** Tools that stand alone at the top of the menu, outside the closed categories. */
export const PRIMARY_TOOL_IDS = ['dashboard', 'inbox'] as const;

/** The one list that says which topic each tool belongs to. Used by the menu, More, page buttons and search. */
export type ToolTopicId = 'sales' | 'purchases' | 'bank' | 'bookkeeping' | 'monthEnd' | 'payrollLoans' | 'reports' | 'settingsHelp';

export interface ToolTopic {
  id: ToolTopicId;
  /** Tool ids in the product's own order inside the topic. */
  tabs: readonly string[];
}

export const TOOL_TOPICS: readonly ToolTopic[] = [
  { id: 'sales', tabs: ['sales', 'estimates', 'crm', 'payments', 'email-inbox'] },
  { id: 'purchases', tabs: ['purchases', 'purchase-orders', 'inventory'] },
  { id: 'bank', tabs: ['banking', 'reconciliation'] },
  { id: 'bookkeeping', tabs: ['transactions', 'register', 'ledger', 'assets', 'recurring', 'credit-notes', 'intercompany', 'query-builder', 'tasks'] },
  { id: 'monthEnd', tabs: ['month-end-close', 'fiscal-periods', 'audit-trail', 'client-queries'] },
  { id: 'payrollLoans', tabs: ['payroll', 'time', 'petty-cash', 'loans'] },
  { id: 'reports', tabs: ['reports', 'charts', 'forecaster', 'budgets', 'projects', 'intelligence', 'copilot', 'practice'] },
  { id: 'settingsHelp', tabs: ['settings', 'data-health', 'support', 'help', 'glossary', 'vault', 'pricing', 'api-hub', 'system-command-center'] },
];

export const TOPIC_ICONS: Record<ToolTopicId, LucideIcon> = {
  sales: ArrowUpRight,
  purchases: ShoppingCart,
  bank: Landmark,
  bookkeeping: BookOpen,
  monthEnd: CalendarDays,
  payrollLoans: Wallet,
  reports: BarChart3,
  settingsHelp: Settings,
};

const TOPIC_BY_TAB = new Map<string, ToolTopicId>(TOOL_TOPICS.flatMap(topic => topic.tabs.map(tab => [tab, topic.id] as const)));

export function topicForTab(tab: string | undefined): ToolTopicId | null {
  return tab ? TOPIC_BY_TAB.get(tab) ?? null : null;
}

function localeOf(language: string): 'en' | 'he' | 'es' {
  return language === 'he' || language === 'es' ? language : 'en';
}

export function topicLabel(topic: ToolTopicId, language = 'en'): string {
  const key = `topic.${topic}` as Parameters<typeof featureSearch.t>[0];
  return featureSearch.t(key, undefined, localeOf(language));
}

export function topicLabelForTab(tab: string | undefined, language = 'en'): string | null {
  const topic = topicForTab(tab);
  return topic ? topicLabel(topic, language) : null;
}

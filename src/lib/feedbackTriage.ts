import type { AppNotification } from '../types';
import { appHelpWords } from '../locales/areas/app-help';

export type FeedbackTag = 'Bug' | 'UX' | 'Tax' | 'Reports' | 'Onboarding' | 'Question';

export const FEEDBACK_TAGS: readonly FeedbackTag[] = [
  'Bug',
  'UX',
  'Tax',
  'Reports',
  'Onboarding',
  'Question',
];

export function feedbackTagStorageKey(workspaceId: string | null | undefined): string {
  return `lf_feedback_triage_tags_v1:${workspaceId || 'default'}`;
}

export function loadFeedbackTags(workspaceId: string | null | undefined): Record<string, FeedbackTag[]> {
  try {
    const raw = localStorage.getItem(feedbackTagStorageKey(workspaceId));
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const result: Record<string, FeedbackTag[]> = {};
    for (const [ticketId, val] of Object.entries(parsed as Record<string, unknown>)) {
      if (Array.isArray(val)) {
        result[ticketId] = val.filter((item): item is FeedbackTag =>
          typeof item === 'string' && (FEEDBACK_TAGS as readonly string[]).includes(item),
        );
      }
    }
    return result;
  } catch {
    return {};
  }
}

export function toggleFeedbackTag(
  workspaceId: string | null | undefined,
  ticketId: string,
  tag: FeedbackTag,
): Record<string, FeedbackTag[]> {
  const current = loadFeedbackTags(workspaceId);
  const existing = current[ticketId] || [];
  const nextForTicket = existing.includes(tag)
    ? existing.filter(item => item !== tag)
    : [...existing, tag];
  const next = { ...current, [ticketId]: nextForTicket };
  try {
    localStorage.setItem(feedbackTagStorageKey(workspaceId), JSON.stringify(next));
  } catch {
    // ignore storage quota errors
  }
  return next;
}

/**
 * G-15: platform support's tags are saved on the ticket (`support.tags`, kept on the server, so they follow them to
 * any device); everyone else keeps their own triage marks in this browser. A ticket support has not tagged yet shows
 * this browser's marks to support too.
 */
export function ticketFeedbackTags(ticket: { id: string; tags?: unknown }, local: Record<string, FeedbackTag[]>, serverTags = true): FeedbackTag[] {
  if (serverTags && Array.isArray(ticket.tags)) {
    const saved = new Set(serverTagList(ticket.tags));
    return FEEDBACK_TAGS.filter(tag => saved.has(tag.toLowerCase()));
  }
  return local[ticket.id] || [];
}

function serverTagList(tags: unknown): string[] {
  return Array.isArray(tags) ? tags.filter((t): t is string => typeof t === 'string').map(t => t.toLowerCase()) : [];
}

/**
 * The ticket's tags after one tag is switched on or off, in the server's form (lower case). Tags the screen has no
 * button for (set through the API or the assistant) are kept. A ticket with no server tags yet starts from `shown`.
 */
export function toggledServerTags(saved: unknown, shown: readonly FeedbackTag[], tag: FeedbackTag): string[] {
  const current = Array.isArray(saved) ? serverTagList(saved) : shown.map(t => t.toLowerCase());
  const key = tag.toLowerCase();
  return current.includes(key) ? current.filter(t => t !== key) : [...current, key];
}

export type NotificationGroupKey =
  | 'payment'
  | 'bank'
  | 'member'
  | 'email'
  | 'query'
  | 'document';

export interface NotificationGroup {
  key: NotificationGroupKey;
  label: string;
  unreadCount: number;
  items: AppNotification[];
}

const GROUP_LABELS: Record<NotificationGroupKey, string> = {
  get payment() { return appHelpWords.t('feedbackTriage.paymentsSettlements'); },
  get bank() { return appHelpWords.t('feedbackTriage.bankingFeedHealth'); },
  get member() { return appHelpWords.t('feedbackTriage.teamWorkspaceAccess'); },
  get email() { return appHelpWords.t('feedbackTriage.emailDelivery'); },
  get query() { return appHelpWords.t('feedbackTriage.questionsRecordWatches'); },
  get document() { return appHelpWords.t('feedbackTriage.invoicesBillsDocuments'); },
};

const GROUP_ORDER: readonly NotificationGroupKey[] = [
  'payment',
  'document',
  'bank',
  'member',
  'email',
  'query',
];

export function classifyNotificationGroup(kind: string): NotificationGroupKey {
  if (kind.startsWith('payment')) return 'payment';
  if (kind.startsWith('bank')) return 'bank';
  if (kind.startsWith('member')) return 'member';
  if (kind.startsWith('email')) return 'email';
  if (kind.startsWith('query')) return 'query';
  return 'document';
}

/**
 * G-20: Groups notifications cleanly by kind family while preserving chronological order within each group.
 */
export function groupNotificationsByType(notifications: readonly AppNotification[]): NotificationGroup[] {
  const buckets = new Map<NotificationGroupKey, AppNotification[]>();
  for (const notice of notifications) {
    const key = classifyNotificationGroup(notice.kind);
    const list = buckets.get(key) ?? [];
    list.push(notice);
    buckets.set(key, list);
  }
  return GROUP_ORDER
    .filter(key => (buckets.get(key)?.length ?? 0) > 0)
    .map(key => {
      const items = buckets.get(key) ?? [];
      return {
        key,
        label: GROUP_LABELS[key],
        unreadCount: items.filter(item => !item.read).length,
        items,
      };
    });
}

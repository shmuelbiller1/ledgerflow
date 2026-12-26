import { runNamedCommand } from './commandByName';
import { useAuthStore } from '../stores/useAuthStore';
import type { SupportTicket, SupportMessage } from '../types';
import { APP_VERSION } from './appVersion';
import { attachmentProblem, MAX_ATTACHMENT_BYTES, formatBytes } from './attachments';
import { maskCardNumbers } from './cardNumberMask';
import { shellWords } from '../locales/areas/shell-words';

/** Validate before creating a ticket; the attachment service retains its own size check. */
export function feedbackScreenshotProblem(file: Pick<File, 'name' | 'size' | 'type'>): string | null {
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) return shellWords.t('feedbackTicket.choosePngJpegWebpScreenshot');
  if (file.size > MAX_ATTACHMENT_BYTES) return shellWords.t('feedbackTicket.chooseScreenshotNoLargerThan', { bytes: formatBytes(MAX_ATTACHMENT_BYTES) });
  return attachmentProblem(file);
}

export const FEEDBACK_APP_VERSION = APP_VERSION;
/** The short reference a tester quotes for a report: the first 8 characters of the ticket's id, upper case. */
export function feedbackReference(ticketId: string): string {
  return ticketId.replace(/^feedback-/, '').slice(0, 8).toUpperCase();
}
/** What the message is about; chosen by the tester in "Send feedback". */
export const FEEDBACK_KINDS = [
  { value: 'problem', get label() { return shellWords.t('feedbackTicket.somethingWrongBug'); } },
  { value: 'missing', get label() { return shellWords.t('feedbackTicket.toolFeatureMissing'); } },
  { value: 'question', get label() { return shellWords.t('feedbackTicket.question'); } },
  { value: 'other', get label() { return shellWords.t('businessPresets.somethingElse'); } },
] as const;
export type FeedbackKind = typeof FEEDBACK_KINDS[number]['value'];
const KIND_PREFIX: Record<FeedbackKind, string> = { problem: 'Bug', missing: 'Missing tool', question: 'Question', other: 'Feedback' };
/** The ticket subject, also used as the label of an attached screenshot. Without a kind: "Feedback: <screen>". */
export function feedbackSubject(screen: string, kind?: FeedbackKind): string {
  return `${kind ? KIND_PREFIX[kind] : 'Feedback'}: ${maskCardNumbers(screen.slice(0, 160))}`;
}
export function feedbackRecords(input: { id: string; workspaceId: string; uid: string; screen: string; body: string; date: string; kind?: FeedbackKind; /** features the form named while the person typed, and they sent it all the same */ suggested?: readonly string[]; /** the stable feature ids of those suggestions, never translated */ suggestedIds?: readonly string[] }) {
  const body = maskCardNumbers(input.body.trim());
  if (!body || body.length > 5000) throw new Error(shellWords.t('feedbackTicket.describeWhatHappened15000'));
  const screen = maskCardNumbers(input.screen.slice(0, 160));
  const ticket: SupportTicket = { id: input.id, workspaceId: input.workspaceId, uid: input.uid, subject: feedbackSubject(input.screen, input.kind), status: 'open', priority: 'normal', createdAt: input.date, updatedAt: input.date, lastMessageAt: input.date, lastMessageBy: input.uid, unreadForUser: false, unreadForAdmin: true, errorDiagnostics: { message: shellWords.t('feedbackTicket.screen', { screen }), release: FEEDBACK_APP_VERSION } };
  const message: SupportMessage = { id: `${input.id}-message`, ticketId: input.id, workspaceId: input.workspaceId, authorUid: input.uid, authorRole: 'user', body: `${input.kind ? `Type: ${KIND_PREFIX[input.kind]}\n` : ''}Screen: ${screen}\nApp version: ${FEEDBACK_APP_VERSION}${input.suggested?.length ? `\nSuggested, but not it: ${[...new Set(input.suggested)].join(', ')}` : ''}${input.suggestedIds?.length ? `\nSuggested feature ids: ${[...new Set(input.suggestedIds)].join(', ')}` : ''}\n\n${body}`, createdAt: input.date };
  return { ticket, message };
}
/** The existing append-only ticket/message collections, committed together without an orphan. */
export async function sendFeedback(workspaceId: string, uid: string, screen: string, body: string, kind?: FeedbackKind, suggested?: readonly string[], suggestedIds?: readonly string[]) {
  const state = useAuthStore.getState();
  if (state.currentWorkspaceId !== workspaceId || state.user?.uid !== uid) throw new Error(shellWords.t('feedbackTicket.workspaceChangedReopenFeedback'));
  const records = feedbackRecords({ id: `feedback-${crypto.randomUUID()}`, workspaceId, uid, screen, body, kind, suggested, suggestedIds, date: new Date().toISOString() });
  // `support.ticket` writes the ticket and its first message in ONE transaction on the server, with the owner and the
  // workspace taken from the session — the tab's batch could name a workspace the person had already left
  await runNamedCommand('support.ticket', {
    id: records.ticket.id,
    subject: records.ticket.subject || feedbackSubject(screen, kind),
    body: records.message.body,
    errorDiagnostics: records.ticket.errorDiagnostics,
  }, { workspaceId });
  return records.ticket.id;
}
/**
 * #1333 P3.6: the person said a suggestion was what they looked for. Only the feature's name and the screen are kept, never
 * what they typed: many of these for one feature say that it is hard to find. False when it could not be kept; nobody waits for it.
 */
export async function keepFoundFeature(workspaceId: string, screen: string, feature: string, featureId: string): Promise<boolean> {
  try {
    await runNamedCommand('support.ticket', {
      id: `feedback-${crypto.randomUUID()}`,
      subject: `Found with a suggestion: ${feature.slice(0, 150)}`,
      body: `Type: Found with a suggestion\nFeature: ${featureId.replace(/\s+/g, ' ').slice(0, 120)}\nScreen: ${maskCardNumbers(screen.slice(0, 160))}\nApp version: ${APP_VERSION}`,
      solved: true,
    }, { workspaceId });
    return true;
  } catch { return false; }
}

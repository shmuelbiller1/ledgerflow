/** What the review screen reads from the server's answers, and the words it says about a step and its amounts. */
import { assistantErrorText, assistantTextIn, type AssistantString, type AssistantText } from '../../../components/intelligence/assistantText';
import { uiLanguageNow } from '../../../lib/i18n/uiLanguageNow';
import { formatCurrency } from '../../../lib/moneyFormat';
import type { ReviewManifestView } from '../../../lib/reviewManifestContract';
import { ServerCommandError } from '../../../lib/runCommand';
import { billFieldsOf, type MoneyField, type MoneySummary, type ReviewStep, type SandboxReview, type SkippedStep, type StepState } from '../../../lib/sandboxReviewContract';
import { serverAnswer } from '../../../locales/serverAnswer';

/** One line of the trial balance route's answer (`computeTrialBalance`): whole cents. */
interface BalanceRow { id: string; name: string; code?: string; type: string; debit: number; credit: number; netSigned: number }
export interface TrialBalance { accounts: BalanceRow[]; totalDebit: number; totalCredit: number; isBalanced: boolean }

/** In English; shown through the assistant's text table (A-286). */
export const STATE_LABEL: Record<StepState, AssistantString> = {
  pending: 'Ready to accept', accepted: 'Accepted', rejected: 'Rejected', 'needs-recheck': 'Books changed: recheck', failed: 'Could not be rebuilt', undone: 'Undone',
};
export function parseReview(raw: unknown): SandboxReview {
  const body = raw as SandboxReview;
  if (!body || !Array.isArray(body.steps) || typeof body.revision !== 'string') throw new ServerCommandError(200, assistantTextIn(uiLanguageNow())('The sandbox could not be read'));
  return body;
}

/** The server's words, or a known refusal in the reader's language (A-286). */
export function reviewMessage(err: unknown): string {
  const language = uiLanguageNow();
  const t = assistantTextIn(language);
  if (err instanceof Error || err instanceof ServerCommandError) return assistantErrorText(err, t, language, 'The assistant could not answer.');
  return String(err);
}

export function parseManifest(raw: unknown): ReviewManifestView {
  const body = raw as ReviewManifestView;
  if (!body || typeof body.id !== 'string' || !Array.isArray(body.groups)) throw new ServerCommandError(200, assistantTextIn(uiLanguageNow())('The frozen selection could not be read'));
  return body;
}

export function parseManifestApprove(raw: unknown) {
  const body = raw as { receipt: ReviewManifestView['receipts'][number]; manifest: unknown };
  return { receipt: body.receipt, manifest: parseManifest(body.manifest) };
}

export function parseTrialBalance(raw: unknown): TrialBalance {
  const body = raw as TrialBalance;
  if (!body || !Array.isArray(body.accounts)) throw new ServerCommandError(200, assistantTextIn(uiLanguageNow())('The trial balance could not be calculated'));
  return body;
}

/** Why a step was left out. */
export function reasonText(t: AssistantText, entry: SkippedStep): string {
  switch (entry.reason) {
    case 'dimension-required': {
      const name = entry.message.replace(/^Choose\s+/i, '').trim();
      return name ? t('Choose {name}', { name }) : t('Choose project');
    }
    case 'duplicate': {
      const step = /step\s+(\S+)/.exec(entry.message)?.[1] ?? '';
      return entry.message.startsWith('Probable') ? t('Probable duplicate of step {step}', { step }) : t('Duplicate: same evidence as step {step}', { step });
    }
    case 'high-risk': return t('High-risk: confirm separately');
    case 'read-first': return t('An email: read it, then choose it to send it');
    case 'needs-recheck': return t('Books changed: recheck');
    case 'dependency': return t('Depends on an earlier step that is not ready');
    case 'not-selected': return t('Not selected');
    default: return serverAnswer(entry.message) || t('Not ready');
  }
}

function moneyList(amounts: MoneySummary[], field: MoneyField): string {
  return amounts.filter(row => row[field] !== 0).map(row => formatCurrency(row[field], row.currency)).join(' + ');
}

/** A calculated figure, marked unavailable when any step's posting cannot establish it. */
export function amountText(amounts: MoneySummary[], field: MoneyField, fallbackCurrency: string, t: AssistantText): string {
  if (amounts.length === 0) return formatCurrency(0, fallbackCurrency);
  const calculated = moneyList(amounts, field);
  if (amounts.some(row => row.unestablishedFields.includes(field))) {
    return calculated ? `${calculated} + ${t('Unavailable')}` : t('Unavailable');
  }
  return calculated || formatCurrency(0, fallbackCurrency);
}

export function notEstablishedSteps(amounts: MoneySummary[], byId: Map<string, ReviewStep>): string {
  return [...new Set(amounts.flatMap(row => row.unestablishedStepIds))]
    .map(id => { const row = byId.get(id); return row ? `${row.position}. ${row.preview.title}` : id; })
    .join(', ');
}

export function sourceReferenceOf(step: ReviewStep): string {
  const wrapper = step.input && typeof step.input === 'object' ? step.input as Record<string, unknown> : undefined;
  const key = step.command === 'bill.create' ? 'bill' : step.command === 'invoice.create' ? 'invoice' : undefined;
  const doc = key && wrapper && typeof wrapper[key] === 'object' && wrapper[key] !== null ? wrapper[key] as Record<string, unknown> : undefined;
  const metadata = doc && typeof doc.metadata === 'object' && doc.metadata !== null ? doc.metadata as Record<string, unknown> : undefined;
  for (const name of ['sourceRef', 'sourceDocumentId', 'evidenceRef', 'externalId', 'messageId']) {
    const value = metadata?.[name];
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return '';
}

export function propertyOf(step: ReviewStep, projects: Array<{ id: string; name?: string }>): string | null {
  if (step.command !== 'bill.create') return null;
  const fields = billFieldsOf(step.input);
  if (!fields) return null;
  if (!fields.projectId) return '';
  return projects.find(project => project.id === fields.projectId)?.name || fields.projectId;
}

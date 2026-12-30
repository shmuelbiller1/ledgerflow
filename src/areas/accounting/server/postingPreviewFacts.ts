import type { CommandContext, CommandPreview } from '../../../server/commands/types';
import {
  buildPreviewPosting,
  isWaitingStatus,
  postingOutcomes,
  postingPreviewLines,
  type PreviewOutcome,
  type PreviewPosting,
  type PreviewPostingFacts,
} from '../domain/postingPreview';

type ReadContext = Pick<CommandContext, 'db' | 'workspaceId' | 'workspace'>;

/** Loads the accounts, labels and parties needed to describe the prepared ledger lines. Read only. */
export async function previewPostingFacts(ctx: ReadContext, options: { heldStatus?: string; date?: string; currency?: string } = {}): Promise<PreviewPostingFacts> {
  const [accountSnap, customerSnap, vendorSnap] = await Promise.all([
    ctx.db.collection('chartAccounts').where('workspaceId', '==', ctx.workspaceId).get(),
    ctx.db.collection('customers').where('workspaceId', '==', ctx.workspaceId).get(),
    ctx.db.collection('vendors').where('workspaceId', '==', ctx.workspaceId).get(),
  ]);
  const parties: Record<string, { name?: string; type?: string }> = {};
  for (const doc of customerSnap.docs) {
    const data = doc.data() as Record<string, unknown>;
    if (typeof data.name === 'string') parties[doc.id] = { name: data.name, type: 'customer' };
  }
  for (const doc of vendorSnap.docs) {
    const data = doc.data() as Record<string, unknown>;
    if (typeof data.name === 'string') parties[doc.id] = { name: data.name, type: 'vendor' };
  }
  return {
    accounts: accountSnap.docs.map(doc => ({ id: doc.id, ...doc.data() })),
    dimensions: Array.isArray(ctx.workspace.dimensions) ? ctx.workspace.dimensions as Array<Record<string, unknown>> : undefined,
    parties,
    workspace: ctx.workspace,
    ...options,
  };
}

/** Adds the exact posting lines and side-effect sentences to a command preview. */
export async function withPostingPreview(
  ctx: ReadContext,
  preview: CommandPreview,
  transactions: unknown[],
  options: {
    heldStatus?: string;
    date?: string;
    currency?: string;
    outcomes?: PreviewOutcome[];
    posting?: PreviewPosting;
  } = {},
): Promise<CommandPreview> {
  const facts = await previewPostingFacts(ctx, { heldStatus: options.heldStatus, date: options.date, currency: options.currency });
  const posting = options.posting ?? buildPreviewPosting(transactions, facts);
  const existing = (await ctx.db.collection('transactions').where('workspaceId', '==', ctx.workspaceId).get()).docs;
  const draftsWaiting = existing.filter(doc => {
    const tx = doc.data() as { status?: unknown };
    return isWaitingStatus(tx.status);
  }).length;
  const extra = [...(options.outcomes || [])];
  if (draftsWaiting > 0 && !extra.some(outcome => outcome.kind === 'waiting_drafts')) {
    extra.push({
      kind: 'waiting_drafts', count: draftsWaiting,
      message: `${draftsWaiting} ${draftsWaiting === 1 ? 'draft is' : 'drafts are'} waiting for review and counted as waiting, not posted, in the books.`,
    });
  }
  const outcomes = postingOutcomes(posting, extra);
  const lines = [
    ...preview.lines,
    ...postingPreviewLines(posting),
    ...outcomes.map(outcome => outcome.message),
  ];
  const accounts = posting?.lines.length
    ? posting.lines.map(line => ({
      accountId: line.accountId,
      ...(line.accountName ? { accountName: line.accountName } : {}),
      ...(line.accountCode ? { accountCode: line.accountCode } : {}),
      amountCents: line.amountCents,
      debitCents: line.debitCents,
      creditCents: line.creditCents,
      currency: line.currency,
      date: line.date,
      ...(line.company ? { company: line.company } : {}),
      ...(line.labels ? { labels: line.labels } : {}),
      ...(line.party ? { party: line.party } : {}),
      ...(line.memo ? { description: line.memo } : {}),
    }))
    : preview.accounts;
  return {
    ...preview,
    lines,
    ...(accounts ? { accounts } : {}),
    ...(posting ? { posting } : {}),
    ...(outcomes.length ? { outcomes } : {}),
    waiting: { drafts: draftsWaiting },
  };
}

/** OR-8: how a person decided, in one word and with the next thing to do, the same for every kind of work an app hands in. */
import type { PartnerDecision, PartnerStatusView } from '../../lib/agentPartnerContract';

const NEXT: Record<PartnerDecision | 'went_back', string> = {
  waiting: 'Nothing is recorded yet. Ask again later, or give the person the review link; do not send it a second time.',
  accepted: 'It is recorded as you sent it.',
  accepted_with_changes: 'It is recorded, with changes the person made. Read the records before you build on them.',
  partly_accepted: 'Only a part is recorded. Look at each step, and ask the person before you send the rest again.',
  // a backup was put back after the work was handed in: its records went with it, or they did not
  went_back: 'It was recorded, but these books were put back to an earlier day since then, so it may be gone. Read the records first; if it is missing, ask the person before you send it again.',
  rejected: 'Nothing is recorded. Do not send the same again; ask the person what should be different.',
  undone: 'It was recorded and then taken back. Ask the person before you do it again.',
  not_prepared: 'Nothing is waiting under this id. Send the work again with the same key.',
};
const RECORDED: ReadonlySet<PartnerDecision> = new Set(['accepted', 'accepted_with_changes', 'partly_accepted']);
const DONE = new Set(['accepted', 'rejected', 'undone']);

/** `status` is the view's own word, or the word of the proposal behind it. */
export function decisionOf(status: string, steps: PartnerStatusView['steps'] = []): PartnerDecision | null {
  // handed in, and nobody was asked to decide anything yet
  if (status === 'submitted' || status === 'needs_review') return null;
  if (status === 'not_prepared') return 'not_prepared';
  if (steps.length && steps.every(step => DONE.has(step.status))) {
    const accepted = steps.filter(step => step.status === 'accepted');
    if (accepted.length === steps.length) return steps.some(step => step.changedByPerson) ? 'accepted_with_changes' : 'accepted';
    if (accepted.length) return 'partly_accepted';
    return steps.some(step => step.status === 'undone') ? 'undone' : 'rejected';
  }
  if (status === 'accepted' || status === 'rejected' || status === 'undone') return status;
  return 'waiting';
}

/** `restoredAt`: when a backup was last put back over these books. */
export function withDecision(view: PartnerStatusView, restoredAt?: unknown, status = view.status): PartnerStatusView {
  const decision = view.kind === 'questions' ? null : decisionOf(status, view.steps);
  if (!decision) return view;
  const wentBack = RECORDED.has(decision) && typeof restoredAt === 'string' && restoredAt > view.createdAt;
  return { ...view, decision, next: NEXT[wentBack ? 'went_back' : decision] };
}

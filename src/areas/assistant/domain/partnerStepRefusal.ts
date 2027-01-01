/**
 * Refusals from a step's own input, so an outside assistant cannot reach past what its
 * connection is kept for through a command name that says too little. Pure rules.
 */
import type { PartnerWorkKind } from '../../../lib/agentPartnerContract';
import { recordSaveRefusal } from './recordSaveWork';

/**
 * TB-12 (#2086): the limits must hold on every route to the same effect, so they are read from the step's input too.
 *
 * A command's own name says most of what it does, and the two that say too little are here:
 *
 * - `journal.bulk` posts a batch of entries *and*, in the same call, imports bank statement lines and mutates one
 *   record. A connection kept away from bank work could import a whole statement through it, and a connection whose
 *   owner never allowed deleting could delete an invoice, a bill, an order, a project or a credit with it.
 * - an automation rule records nothing itself: it does the deleting later, on every entry it matches, and inside the
 *   owner's recording limits. A connection may prepare a rule, never one that deletes.
 *
 * The reason is the words a refusal says, so the app can tell the person which limit it hit; `null` means the step's
 * own input adds nothing to its name.
 */
export function partnerStepRefusal(command: string, input: unknown, work?: readonly PartnerWorkKind[]): string | null {
  if (command === 'record.save') return recordSaveRefusal(input, work);
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const body = input as Record<string, unknown>;
  if (command === 'journal.bulk') {
    const bankLines = body.bankLines;
    if (work && !work.includes('bank') && Array.isArray(bankLines) && bankLines.length > 0) {
      return 'It would import bank statement lines, and this connection is not kept for bank work.';
    }
    const mutation = body.entityMutation as { action?: unknown } | undefined;
    if (mutation?.action === 'delete') return 'It would delete a record, and a connection never deletes in the books.';
  }
  if (command === 'autorule.create' || command === 'autorule.update') {
    const rule = (body.rule ?? body.data) as { action?: { deleteTransaction?: unknown } } | undefined;
    if (rule?.action?.deleteTransaction === true) return 'It would make a rule that deletes entries, and a connection never deletes in the books.';
  }
  return null;
}


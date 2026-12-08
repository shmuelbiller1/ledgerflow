/**
 * C-56 (PLAN §10): `savedlist.facts`, the facts of the books and of label values, replaced whole by owners and
 * accountants. The same shape as the other saved lists (savedLists.ts): the service checks the list, re-checks
 * the role inside the command's transaction and writes the only audit line; nothing to undo (the previous facts are in
 * that line). Who verified a fact and when are stamped by the service, never taken from the request.
 */
import { z } from '../../lib/validation';
import type { CommandDefinition } from './types';
import { setFactSources } from '../services/factSourceService';

const body = z.object({
  /** The legacy-style URL carries the workspace; the route reads it there and passes it in. */
  workspaceId: z.string().min(1).max(200).optional(),
}).passthrough();

export const factSourcesSaveCommand: CommandDefinition<typeof body, { facts: unknown }> = {
  name: 'savedlist.facts',
  input: body,
  roles: ['owner', 'accountant'],
  // the service writes in the command's transaction: the facts, their audit line and the retry record commit together
  async handler(ctx, tx, input) {
    return setFactSources(ctx.db, { workspaceId: ctx.workspaceId, uid: ctx.actor, email: ctx.email, facts: (input as Record<string, unknown>).facts }, tx);
  },
  async preview(_ctx, input) {
    const facts = (input as Record<string, unknown>).facts;
    const labels = facts && typeof facts === 'object' && (facts as { labels?: unknown }).labels && typeof (facts as { labels?: unknown }).labels === 'object'
      ? Object.keys((facts as { labels: object }).labels).length : 0;
    return {
      title: 'Save the facts',
      lines: [`The books' facts and ${labels} label value(s) replace the workspace's facts`, 'A fact marked to verify is stamped with you and today', 'Saving writes one audit line'],
    };
  },
  audit() { return null; },
  inverse() { return null; },
  apiKeyScope: 'write:workspaces',
  risk: 'normal',
  describe: {
    sentence: 'Replace the facts kept on the books and on label values (legal form, places, registrations…), each declared or verified with evidence; do not use it to change tax rates or tax profiles.',
    example: { facts: { books: [{ attribute: 'legalForm', value: 'llc', evidence: { kind: 'document', ref: 'Certificate of formation', verify: true } }] } },
    refusals: [
      { code: 'INVALID_INPUT', when: 'A fact has an unknown attribute, no value, a bad date, or asks to verify a declared fact.', next: 'Fix the named fact.' },
      { code: 'NOT_FOUND', when: 'The workspace is not found.', next: 'Check the workspace.' },
      { code: 'FORBIDDEN', when: 'The caller is not an owner or an accountant.', next: 'Ask an owner or an accountant.' },
    ],
  },
};

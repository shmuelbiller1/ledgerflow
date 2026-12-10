/**
 * C-99: `savedlist.entityprofiles`, the profile of an entity — legal name, tax ids, registered
 * address, logo — replaced whole by owners and accountants. The same shape as the other saved lists
 * (savedLists.ts, factSources.ts): the service checks the list, re-checks the role inside the
 * command's transaction and writes the only audit line; nothing to undo (the previous profiles are
 * in that line). Nothing is posted, filed or sent.
 */
import { z } from 'zod';
import type { CommandDefinition } from './types';
import { setEntityProfiles } from '../services/entityProfileService';
import { entityProfilesRevision, removedEntityProfiles } from '../../lib/entityProfiles';

const body = z.object({
  /** The legacy-style URL carries the workspace; the route reads it there and passes it in. */
  workspaceId: z.string().min(1).max(200).optional(),
  /** The revision of the profiles the caller read (returned by every save); a changed set is refused with 409. */
  revision: z.string().min(1).max(64).optional(),
}).passthrough();

export const entityProfilesSaveCommand: CommandDefinition<typeof body, { profiles: unknown }> = {
  name: 'savedlist.entityprofiles',
  input: body,
  roles: ['owner', 'accountant'],
  // the service writes in the command's transaction: the profiles, their audit line and the retry record commit together
  async handler(ctx, tx, input) {
    return setEntityProfiles(ctx.db, { workspaceId: ctx.workspaceId, uid: ctx.actor, email: ctx.email, profiles: (input as Record<string, unknown>).profiles, revision: input.revision }, tx);
  },
  async preview(ctx, input) {
    const profiles = (input as Record<string, unknown>).profiles;
    const labels = profiles && typeof profiles === 'object' && (profiles as { labels?: unknown }).labels && typeof (profiles as { labels?: unknown }).labels === 'object'
      ? Object.keys((profiles as { labels: object }).labels).length : 0;
    const books = profiles && typeof profiles === 'object' && (profiles as { books?: unknown }).books ? 1 : 0;
    // say what the replacement drops, so a caller sending only some profiles sees that the rest go
    const stored = (await ctx.db.collection('workspaces').doc(ctx.workspaceId).get()).data()?.entityProfiles || {};
    const removed = removedEntityProfiles(stored, profiles);
    const stale = input.revision !== undefined && input.revision !== entityProfilesRevision(stored);
    return {
      title: 'Save the entity profiles',
      lines: [
        `${books + labels} entity profile(s) replace the workspace's entity profiles`,
        removed.length ? `${removed.length} profile(s) now kept would be removed: ${removed.slice(0, 5).join(', ')}${removed.length > 5 ? ', …' : ''}` : 'No profile now kept is removed',
        ...(stale ? ['The profiles changed since they were read; saving will be refused'] : []),
        'The legal name, tax ids, address and logo of each entity are kept',
        'Saving writes one audit line',
      ],
    };
  },
  audit() { return null; },
  inverse() { return null; },
  apiKeyScope: 'write:workspaces',
  risk: 'normal',
  describe: {
    sentence: 'Replace the profile of each entity — the books and label values — with its legal name, tax identification numbers, registered address and logo; do not use it to change facts, tax rates or document branding.',
    example: { profiles: { books: { legalName: 'Acme Ltd', taxIds: [{ country: 'IL', kind: 'vat', value: '123456789' }] } } },
    refusals: [
      { code: 'INVALID_INPUT', when: 'A profile has a blank tax id, a country that is not two uppercase letters, a logo that is not a PNG or JPEG, or too many entities.', next: 'Fix the named profile.' },
      { code: 'NOT_FOUND', when: 'The workspace is not found.', next: 'Check the workspace.' },
      { code: 'CONFLICT', when: 'The revision sent is not the revision of the stored profiles: someone saved them since they were read.', next: 'Read the profiles again and resend with the new revision.' },
      { code: 'FORBIDDEN', when: 'The caller is not an owner or an accountant.', next: 'Ask an owner or an accountant.' },
    ],
  },
};

// P-04-3: preview handlers that read a record by id without checking that it belongs to ctx.workspaceId
import { chartAccountDeleteCommand } from '../../../src/server/commands/chartAccounts';
import { supportStatusCommand } from '../../../src/server/commands/support';
const foreign = { workspaceId: 'ws_OTHER', code: '6990', name: 'Owner loan – J. Doe (confidential)', subject: 'Refund dispute with ACME, ref 4471' };
const db = { collection: () => ({ doc: () => ({ get: async () => ({ exists: true, id: 'x', data: () => foreign }) }) }) };
const ctx = { db, workspaceId: 'ws_MINE', actor: 'u1', user: { uid: 'u1' }, workspace: {} } as never;
console.log('chartaccount.delete preview:', JSON.stringify(await chartAccountDeleteCommand.preview!(ctx, { id: 'acc_of_other_ws' } as never)));
console.log('support.status preview:     ', JSON.stringify(await supportStatusCommand.preview!(ctx, { ticketId: 't_other', status: 'closed' } as never)));

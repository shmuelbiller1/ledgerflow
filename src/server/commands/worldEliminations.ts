/**
 * #1319 Path B posted world eliminations command (`consolidation.postworldeliminations`).
 *
 * Separate from `consolidation.posteliminations` (Path A separate-workspace pairs) and not a
 * substitute for self-balancing dimensions. It posts balanced elimination journals inside one
 * workspace for matched inter-world P&L entries, with deterministic ids, period-lock checks,
 * transaction validation, commit-time source recheck and an audit row.
 */
import { z, optionalNonempty } from '../../lib/validation';
import { directoryAuthorityOf } from '../../areas/platform/server/platformAdminDirectory';
import type { ChartAccount, DimensionNode, Transaction } from '../../types';
import { entriesByValueCode } from '../../lib/labelShares';
import { FieldValue, type Query, type QuerySnapshot } from '../db/firestore';
import { TransactionValidator } from '../../kernel/validation/TransactionValidator';
import { ledgerCreate } from '../services/ledgerDoor';
import { postingLock, lockMessage, worldValuesOfEntry } from '../../lib/periodLock';
import { CommandRefusal } from '../utils/commandExecutor';
import { WRITERS, type CommandContext, type CommandDefinition } from './types';
import {
  buildWorldEliminationPlan,
  findWorldAxis,
  worldEliminationSourceFingerprint,
  type WorldEliminationPlan,
  type WorldEliminationPlanEntry,
} from '../services/worldEliminationService';

function isRealIsoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}
const isoDate = (field: string) => z.string().refine(isRealIsoDate, `${field} must be a real date in YYYY-MM-DD format`);

const worldPostInput = z.object({
  workspaceId: optionalNonempty,
  asOfDate: isoDate('asOfDate').optional(),
  postDate: isoDate('postDate').optional(),
}).strict();

interface PreparedWorldPost {
  plan: WorldEliminationPlan;
  validated: WorldEliminationPlanEntry[];
  fingerprint: string;
  workspace: Record<string, unknown>;
}

/**
 * The books the plan is made from, read before it and again as it posts. A company may be named by its code, its name or
 * another name: read as they stand, an ordinary entry inside one company looked like trade between two, and its real income
 * was taken out of the group's.
 */
async function booksByWorld(db: CommandContext['db'], workspaceId: string, axis: string, read: (rows: Query) => Promise<QuerySnapshot> = rows => rows.get()) {
  const of = (collection: string) => read(db.collection(collection).where('workspaceId', '==', workspaceId));
  const [entries, chart, values] = [await of('transactions'), await of('chartAccounts'), await of('dimensionNodes')];
  return {
    transactions: entriesByValueCode(entries.docs.map(d => ({ ...(d.data() as Transaction), id: d.id })), axis, values.docs.map(d => d.data() as unknown as DimensionNode)),
    accounts: chart.docs.map(d => ({ ...(d.data() as ChartAccount), id: d.id })),
  };
}

async function prepareWorldPost(ctx: Pick<CommandContext, 'db' | 'workspaceId' | 'workspace' | 'user' | 'actor'>, input: z.output<typeof worldPostInput>): Promise<PreparedWorldPost> {
  if (input.workspaceId && input.workspaceId !== ctx.workspaceId) throw new CommandRefusal('Workspace mismatch', 403, 'WORKSPACE_SCOPE');
  const workspace = (await ctx.db.collection('workspaces').doc(ctx.workspaceId).get()).data();
  if (!workspace) throw new CommandRefusal('Workspace not found', 404, 'WORKSPACE_NOT_FOUND');
  const axis = findWorldAxis(workspace);
  if (!axis) throw new CommandRefusal('Add a world axis (a dimension with isWorld: true) before posting Path B world eliminations.', 400, 'NO_WORLD_AXIS');
  const { transactions, accounts } = await booksByWorld(ctx.db, ctx.workspaceId, axis.id);
  let plan: WorldEliminationPlan;
  try {
    plan = buildWorldEliminationPlan({
      workspaceId: ctx.workspaceId, workspace, transactions, accounts,
      ...(input.asOfDate ? { asOfDate: input.asOfDate } : {}),
      ...(input.postDate ? { postDate: input.postDate } : {}),
      uid: ctx.actor,
    });
  } catch (err) {
    const e = err as { status?: number; code?: string; message?: string };
    throw new CommandRefusal(e.message || 'World elimination plan failed', e.status || 400, e.code || 'INVALID_INPUT');
  }
  const accountsMap = new Map<string, { workspaceId?: string; name?: string }>(accounts.map(a => [String(a.id), { workspaceId: ctx.workspaceId, name: String(a.name || '') }]));
  const validated: WorldEliminationPlanEntry[] = [];
  for (const planned of plan.entries) {
    let entry: Record<string, unknown>;
    try {
      entry = await TransactionValidator.validateAndPrepare(planned.entry, {
        db: ctx.db, workspaceId: ctx.workspaceId,
        user: { ...directoryAuthorityOf(ctx.user), uid: ctx.actor }, wsData: workspace, accountsMap,
      }, undefined, undefined, { consolidationElimination: true }) as unknown as Record<string, unknown>;
    } catch (err) {
      if (err instanceof CommandRefusal) throw err;
      const message = err instanceof Error ? err.message : String(err);
      if (/period locked/i.test(message)) throw new CommandRefusal(message, 400, 'PERIOD_LOCKED');
      throw new CommandRefusal(`A world elimination entry could not be validated: ${message}`, 409, 'CONFLICT');
    }
    validated.push({ ...planned, entry });
  }
  return { plan, validated, fingerprint: worldEliminationSourceFingerprint(workspace, transactions, accounts), workspace };
}

export interface WorldEliminationsResult {
  asOfDate: string;
  postDate: string;
  worldAxisId: string;
  totalEliminatedCents: number;
  worlds: string[];
  posted: Array<{ entryId: string; sourceTxId: string; worlds: string[]; amountCents: number }>;
  skipped: WorldEliminationPlan['skipped'];
  quarantined: WorldEliminationPlan['quarantined'];
}

export const worldPostEliminationsCommand: CommandDefinition<typeof worldPostInput, WorldEliminationsResult, PreparedWorldPost> = {
  name: 'consolidation.postworldeliminations',
  input: worldPostInput,
  roles: WRITERS,
  allowPlatformAdmin: true,
  apiKeyScope: 'write:transactions',
  implicitIdempotency: true,
  async authorizeInput(ctx, input) {
    if (input.workspaceId && input.workspaceId !== ctx.workspaceId) throw new CommandRefusal('Workspace mismatch', 403, 'WORKSPACE_SCOPE');
  },
  async prepare(ctx, input) {
    return prepareWorldPost(ctx, input);
  },
  async handler(ctx, tx, _input) {
    const prepared = ctx.prepared as PreparedWorldPost;
    const wsRef = ctx.db.collection('workspaces').doc(ctx.workspaceId);
    const wsNow = (await tx.get(wsRef)).data();
    const axis = wsNow && findWorldAxis(wsNow);
    if (!wsNow || !axis) throw new CommandRefusal('The workspace world axis changed after preparation. Run the command again.', 409, 'CONFLICT');
    const { transactions, accounts } = await booksByWorld(ctx.db, ctx.workspaceId, axis.id, rows => tx.get(rows));
    if (worldEliminationSourceFingerprint(wsNow, transactions, accounts) !== prepared.fingerprint) {
      throw new CommandRefusal('The books changed after this world elimination preview. Run the command again.', 409, 'CONFLICT');
    }
    const skipped = prepared.plan.skipped.slice();
    for (const item of prepared.validated) {
      const lock = postingLock(String(item.entry.date), wsNow, ctx.actor, worldValuesOfEntry(item.entry, wsNow));
      if (lock) throw new CommandRefusal(lockMessage(String(item.entry.date), lock), 400, 'PERIOD_LOCKED');
    }
    const existing = new Set<string>();
    for (const item of prepared.validated) {
      if ((await tx.get(ctx.db.collection('transactions').doc(item.entryId))).exists) existing.add(item.entryId);
    }
    const posted: WorldEliminationsResult['posted'] = [];
    for (const item of prepared.validated) {
      if (existing.has(item.entryId)) {
        skipped.push({ sourceTxId: item.sourceTxId, reason: 'already_posted_during_commit' });
        continue;
      }
      ledgerCreate(tx, ctx.db.collection('transactions').doc(item.entryId), {
        ...item.entry, createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp(),
      });
      posted.push({ entryId: item.entryId, sourceTxId: item.sourceTxId, worlds: item.worlds, amountCents: item.amountCents });
    }
    return {
      asOfDate: prepared.plan.asOfDate,
      postDate: prepared.plan.postDate,
      worldAxisId: prepared.plan.worldAxisId,
      totalEliminatedCents: posted.reduce((s, p) => s + p.amountCents, 0),
      worlds: prepared.plan.worlds,
      posted,
      skipped,
      quarantined: prepared.plan.quarantined,
    };
  },
  async preview(ctx, input) {
    const prepared = await prepareWorldPost(ctx, input);
    return {
      title: 'Post Path B world elimination entries',
      lines: [
        `${prepared.validated.length} world elimination entr${prepared.validated.length === 1 ? 'y' : 'ies'} in this workspace as of ${prepared.plan.asOfDate} (posting ${prepared.plan.postDate})`,
        prepared.plan.worlds.length ? `Worlds: ${prepared.plan.worlds.join(', ')}` : 'No inter-world worlds matched',
        prepared.plan.skipped.length ? `${prepared.plan.skipped.length} already posted will be skipped` : 'Nothing already posted will be skipped',
        prepared.plan.quarantined.length ? `${prepared.plan.quarantined.length} entry(ies) quarantined will not post` : 'No entry is quarantined',
        'Elimination journals are consolidation-only; ordinary ledgers and reports exclude them.',
      ],
    };
  },
  audit(_input, result) {
    return {
      action: 'WORLD_ELIMINATIONS_POSTED',
      entityType: 'consolidation',
      entityId: result.postDate,
      description: `Posted ${result.posted.length} Path B world elimination entr${result.posted.length === 1 ? 'y' : 'ies'} as of ${result.asOfDate} (${result.quarantined.length} quarantined)`,
      details: {
        scope: 'world', asOfDate: result.asOfDate, postDate: result.postDate, worldAxisId: result.worldAxisId,
        worlds: result.worlds, totalEliminatedCents: result.totalEliminatedCents,
        posted: result.posted, skipped: result.skipped, quarantined: result.quarantined,
      },
    };
  },
  inverse() { return null; },
  risk: 'normal',
  describe: {
    sentence: 'Post balanced consolidation-only elimination journals for matched inter-world profit-and-loss entries inside one workspace (Path B); do not use it for separate-workspace group pairs or as self-balancing.',
    example: { asOfDate: '2026-10-31', postDate: '2026-10-31' },
    refusals: [
      { code: 'NO_WORLD_AXIS', when: 'The workspace has no dimension marked isWorld.', next: 'Add a world axis in Settings → Labels.' },
      { code: 'ROLE_REQUIRED', when: 'The caller cannot write in this workspace.', next: 'Ask for an owner, accountant or bookkeeper role.' },
      { code: 'PERIOD_LOCKED', when: 'The posting date is closed in this workspace.', next: 'Choose an open postDate.' },
      { code: 'CONFLICT', when: 'The books changed after preview or an entry failed validation.', next: 'Run the command again after reviewing the books.' },
      { code: 'INVALID_INPUT', when: 'A date is not a real YYYY-MM-DD date.', next: 'Supply real dates.' },
    ],
  },
};

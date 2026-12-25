/**
 * OR-7: a connected app saves its place in a long job, and carries on from there after a stop, also in a new conversation.
 * It is the app's own note: the name of the job, its steps, which are done and where to go on. It changes nothing in the
 * books and gives no right to do so. The person sees the progress beside the connection. The app names the job itself, so
 * a save whose answer was lost is sent again without making a second one.
 */
import { z } from 'zod';
import type { Firestore } from '../db/firestore';
import { AGENT_GRANTS_COLLECTION, AgentGrantRefused, requireAgentOperation, type AgentGrantContext, type AgentGrantRecord } from '../auth/agentGrant';
import { redactForLogs } from '../../lib/logRedaction';
import { PARTNER_RUNS_FINISHED_KEPT, PARTNER_RUNS_UNFINISHED, type PartnerRun, type PartnerRunSaved } from '../../lib/agentPartnerContract';
import { cutLongNumbers } from './partnerRecordView';

const name = z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,79}$/);
const text = (max: number) => z.string().trim().min(1).max(max);

export const partnerRunInput = z.object({
  run: name.describe('Your own name for this job, always the same one, in letters, digits, dots and dashes: "close-2026-11". Saving under it again goes on with it.'),
  revision: z.number().int().min(1).optional().describe('The revision of the last answer about this job. Leave it out only when you start the job.'),
  title: text(120).optional().describe('What the job is, in one line the person can read. Needed when you start it.'),
  steps: z.array(z.object({ id: name, title: text(120) }).strict()).min(1).max(50).optional().describe('The steps of the job, in order. Needed when you start it. Sent again later it replaces the list; a step with the same id stays done.'),
  done: z.array(z.object({
    id: name.describe('The id of the step.'),
    result: text(120).optional().describe('What came out: the id of the draft or record.'),
  }).strict()).max(50).optional().describe('Steps that are done now.'),
  position: z.string().max(500).nullable().optional().describe('Where to go on inside the present step, in your own words or as the nextCursor of a list. null takes it away.'),
  state: z.enum(['working', 'finished', 'dropped']).optional().describe('finished = all of it is done; dropped = you will not go on with it.'),
}).strict();

/** An app's own key or token, which nobody may keep here. */
const APP_KEY = /lf[a-z]{0,2}_[A-Za-z0-9_-]{20,}/;
const clean = (value: string) => cutLongNumbers(redactForLogs(value));

type RunChange = z.infer<typeof partnerRunInput>;

function changed(before: PartnerRun | undefined, input: RunChange, at: string): PartnerRun {
  const doneBefore = new Map((before?.steps ?? []).filter(step => step.done).map(step => [step.id, step]));
  const steps = (input.steps ?? before?.steps ?? []).map(step => ({ ...doneBefore.get(step.id), id: step.id, title: clean(step.title) }));
  if (new Set(steps.map(step => step.id)).size !== steps.length) throw new AgentGrantRefused('Two steps have the same id', 400, 'INVALID_INPUT');
  for (const { id, result } of input.done ?? []) {
    const index = steps.findIndex(step => step.id === id);
    if (index < 0) throw new AgentGrantRefused(`This job has no step "${id}"`, 400, 'INVALID_INPUT', { steps: steps.map(step => step.id) });
    steps[index] = { ...steps[index], done: true, ...(result ? { result: clean(result) } : {}) };
  }
  const position = input.position === undefined ? before?.position : input.position ?? undefined;
  return {
    run: input.run, revision: (before?.revision ?? 0) + 1, title: input.title ? clean(input.title) : before?.title ?? '', state: input.state ?? before?.state ?? 'working',
    steps, ...(position ? { position } : {}), startedAt: before?.startedAt ?? at, updatedAt: at,
  };
}

/** What an app has to say about a job; the revision and the times are ours. */
const said = ({ title, state, steps, position }: PartnerRun) => JSON.stringify([title, state, steps.map(step => [step.id, step.title, step.done === true, step.result ?? '']), position ?? '']);

export const unfinishedRuns = (grant: Pick<AgentGrantRecord, 'runs'>): PartnerRun[] => (grant.runs ?? []).filter(run => run.state === 'working');

export async function savePartnerRun(db: Firestore, context: AgentGrantContext, raw: unknown, now = Date.now()): Promise<PartnerRunSaved> {
  requireAgentOperation(context, 'status.read');
  const parsed = partnerRunInput.safeParse(raw ?? {});
  if (!parsed.success) throw new AgentGrantRefused('Give the name of the job and what changed in it', 400, 'INVALID_INPUT', parsed.error.issues);
  const input = parsed.data;
  if (input.position && APP_KEY.test(input.position)) throw new AgentGrantRefused('A key or token cannot be kept in the position', 400, 'INVALID_INPUT');
  const at = new Date(now).toISOString();
  return db.runTransaction(async tx => {
    const ref = db.collection(AGENT_GRANTS_COLLECTION).doc(context.grant.id);
    const grant = (await tx.get(ref)).data() as AgentGrantRecord | undefined;
    if (!grant || grant.workspaceId !== context.workspaceId) throw new AgentGrantRefused('This grant no longer exists', 401, 'AGENT_GRANT_NOT_FOUND');
    const runs = grant.runs ?? [];
    const before = runs.find(run => run.run === input.run);
    if (!before && !(input.title && input.steps)) throw new AgentGrantRefused('This job is not saved yet: give its title and its steps', 404, 'NOT_FOUND', { unfinished: unfinishedRuns(grant).map(run => run.run) });
    const next = changed(before, input, at);
    // the same save again, after its answer was lost
    if (before && said(before) === said(next)) return { saved: before, created: false };
    if (before && input.revision !== before.revision) {
      throw new AgentGrantRefused('This job was saved meanwhile, perhaps by another conversation of yours. Read where it stands now, then save again.', 409, 'RUN_CHANGED', { current: before });
    }
    const others = runs.filter(run => run.run !== input.run);
    if (next.state === 'working' && unfinishedRuns({ runs: others }).length >= PARTNER_RUNS_UNFINISHED) {
      throw new AgentGrantRefused(`This connection already has ${PARTNER_RUNS_UNFINISHED} unfinished jobs. Finish or drop one first.`, 409, 'RUN_LIMIT', { unfinished: unfinishedRuns({ runs: others }).map(run => run.run) });
    }
    const all = [...others, next];
    const ended = all.filter(run => run.state !== 'working').slice(-PARTNER_RUNS_FINISHED_KEPT);
    tx.set(ref, { ...grant, runs: all.filter(run => run.state === 'working' || ended.includes(run)) }, { merge: false });
    return { saved: next, created: !before };
  });
}

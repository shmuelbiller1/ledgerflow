/**
 * #1470 E18 (docs/PLAN.md §21): what Flo drafted in one answer is recorded without asking when it is inside the limits
 * the owner set for Flo. Same rules, same checks and the same code as for a connected app (`recordingAlone.ts`).
 */
import type express from 'express';
import type { Firestore } from '../db/firestore';
import { bookCurrencyFrom } from '../../lib/bookCurrency';
import { FLO_RECORDING, floRecordingOn, floRecordingSwitch, type FloRecordingReport, type FloRecordingSwitch } from '../../lib/floRecording';
import { RECORDING_GROUPS } from '../../lib/recordingRules';
import { requestUser } from '../auth/requestUser';
import { reviewSandbox } from '../commands/sandboxReview';
import { isUnresolved } from '../commands/sandboxReviewPlan';
import { requireWorkspaceOwner, AgentGrantRefused } from '../auth/agentGrant';
import { writeServerAuditLog } from './auditLogService';
import { recordInRounds, type RecordingAllowance, type RecordingHolder } from './recordingAlone';
import { agentRecordingFields, nextAgentRecordingSwitch, recordingChoiceProblems, recordingDay } from './partnerRecording';
import { isAssistantWorldScoped } from './agentOperations';
import type { z } from '../../lib/validation';

type Books = Record<string, unknown>;

function allowanceOf(workspace: Books, now: number): RecordingAllowance | null {
  if (isAssistantWorldScoped(workspace)) return null;
  const on = floRecordingOn(workspace);
  if (!on) return null;
  const daily = floRecordingSwitch(workspace).daily;
  return { ...on, spentToday: daily?.day === recordingDay(now) && Number.isSafeInteger(daily.acceptedCents) ? daily.acceptedCents : 0 };
}

/**
 * Records those of `stepIds` that are inside the limits, in the name of the person who asked, so their own role still
 * counts. Null when the switch is off. A step that changed, or is in any doubt, stays in the draft.
 */
export async function recordFloSteps(db: Firestore, req: express.Request, scope: { workspaceId: string; sandboxId: string },
  stepIds: readonly string[], now = Date.now()): Promise<FloRecordingReport | null> {
  const user = requestUser(req);
  if (!stepIds.length || !user?.uid || user.assistantSandboxId || user.usedApiKeyId || user.developerWorkspaceId || user.agentGrantId) return null;
  const workspace = (await db.collection('workspaces').doc(scope.workspaceId).get()).data() as Books | undefined;
  const allowed = workspace && allowanceOf(workspace, now);
  if (!allowed) return null;
  const holder: RecordingHolder = {
    ...allowed, ...scope, workspace, home: bookCurrencyFrom(workspace) ?? '', request: req,
    marks: { via: 'flo_record', switchedOnBy: allowed.limit.byUid, recordedAlone: true },
    async readAgain(runner) {
      const { rows } = await runner.query<{ data: Books }>(`select data from ${db.tableSource('workspaces')} where id = $1 for update`, [scope.workspaceId]);
      return rows[0] ? allowanceOf(rows[0].data, now) : null;
    },
    async addToDay(runner, cents) {
      const dayPath = `scheduledWorkflows,${FLO_RECORDING},daily`;
      await runner.query(`update ${db.tableSource('workspaces')} set data = jsonb_set(data, string_to_array($4, ','),
        jsonb_build_object('day', $2::text, 'acceptedCents', $3::bigint + case when data #>> string_to_array($5, ',') = $2::text
          then coalesce((data #>> string_to_array($6, ','))::bigint, 0) else 0 end)) where id = $1`,
        [scope.workspaceId, recordingDay(now), cents, dayPath, `${dayPath},day`, `${dayPath},acceptedCents`]);
    },
  };
  const review = await reviewSandbox(req, scope, { kind: 'review' }, db);
  const mine = review.steps.filter(step => stepIds.includes(step.id) && isUnresolved(step));
  const { recorded, waiting } = await recordInRounds(db, holder, review, step => stepIds.includes(step.id), now);
  return {
    recorded: recorded.map(stepId => ({ stepId, title: String(mine.find(step => step.id === stepId)?.preview.title ?? '') })),
    waiting,
  };
}

export const floRecordingInput = agentRecordingFields.omit({ mode: true }).strict().superRefine(recordingChoiceProblems);

/** The owner turns Flo's recording on or off, or changes its amounts or kinds of work. Nothing already recorded changes. */
export async function setFloRecording(db: Firestore, workspaceId: string, actor: { uid: string; email?: string },
  input: z.infer<typeof floRecordingInput>, now = Date.now()): Promise<FloRecordingSwitch> {
  await requireWorkspaceOwner(db, workspaceId, actor.uid);
  const ref = db.collection('workspaces').doc(workspaceId);
  let saved: FloRecordingSwitch = {};
  await db.runTransaction(async tx => {
    const workspace = ((await tx.get(ref)).data() ?? {}) as Books;
    const currency = bookCurrencyFrom(workspace) ?? '';
    if (input.enabled && !currency) throw new AgentGrantRefused('Set the currency of these books first', 409, 'CURRENCY_REQUIRED');
    const previous = floRecordingSwitch(workspace);
    const groups = input.groups ? RECORDING_GROUPS.filter(group => input.groups!.includes(group)) : previous.groups;
    saved = { ...previous, ...nextAgentRecordingSwitch(previous, input, currency, actor.uid, new Date(now).toISOString()), ...(groups ? { groups } : {}) };
    if (input.askAbovePerDayCents === null) delete saved.askAbovePerDayCents;
    tx.update(ref, { scheduledWorkflows: { ...(workspace.scheduledWorkflows as object | undefined), [FLO_RECORDING]: saved } });
    await writeServerAuditLog({
      workspaceId, uid: actor.uid, ...(actor.email ? { email: actor.email } : {}),
      action: 'FLO_RECORDING_CHANGED', entityType: 'workspace', entityId: workspaceId,
      details: {
        description: `${input.enabled ? 'Turned on' : 'Turned off'} recording alone for the assistant`, enabled: input.enabled,
        askAboveCents: saved.askAboveCents ?? null, askAbovePerDayCents: saved.askAbovePerDayCents ?? null, currency: saved.currency ?? null, ...(groups ? { groups } : {}),
      },
    }, { db, tx });
  });
  return saved;
}

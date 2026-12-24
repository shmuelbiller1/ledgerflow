/**
 * #1470 E18 (docs/PLAN.md §21): the owner's control for Flo's own recording switch.
 *
 * The switch lives on the workspace (`floRecording`) and starts off. Only a clear `enabled: true` with an
 * amount turns it on; an empty or missing body is refused and changes nothing. Changes are audited in the
 * same transaction as the workspace update.
 */
import { z } from 'zod';
import type { Firestore } from '../db/firestore';
import { AgentGrantRefused, requireWorkspaceOwner } from '../auth/agentGrant';
import { writeServerAuditLog } from './auditLogService';
import { nextAgentRecordingSwitch } from './partnerRecording';
import { bookCurrencyFrom } from '../../lib/bookCurrency';
import { DEFAULT_RECORDING_GROUPS, RECORDING_GROUPS, type RecordingGroup } from '../../lib/recordingRules';
import type { FloRecordingSettings } from '../../lib/floRecording';
import type { RecordMatchesSwitchWithDaily } from '../../lib/scheduledWork';

export const floRecordingSettingSchema = z.object({
  enabled: z.boolean(),
  /** required when turning on: the amount above which Flo always asks, in the books' currency's smallest unit */
  askAboveCents: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional(),
  /** optional: everything Flo records in one day, in the books' currency's smallest unit */
  askAbovePerDayCents: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).nullable().optional(),
  /** groups of work Flo may record; omitted keeps the saved choice, and an empty list allows nothing */
  groups: z.array(z.enum(RECORDING_GROUPS)).max(RECORDING_GROUPS.length).optional(),
}).strict().superRefine((value, ctx) => {
  if (value.enabled && value.askAboveCents === undefined) ctx.addIssue({ code: 'custom', path: ['askAboveCents'], message: 'Give the amount above which it always asks' });
  if (value.groups && new Set(value.groups).size !== value.groups.length) ctx.addIssue({ code: 'custom', path: ['groups'], message: 'List each group once' });
});
export type FloRecordingSettingInput = z.infer<typeof floRecordingSettingSchema>;

export interface FloRecordingView {
  recordAlone: RecordMatchesSwitchWithDaily | null;
  groups: RecordingGroup[];
  available: readonly RecordingGroup[];
  defaultGroups: readonly RecordingGroup[];
}

function settingsOf(workspace: Record<string, unknown>): FloRecordingSettings {
  const stored = workspace.floRecording;
  return stored && typeof stored === 'object' && !Array.isArray(stored) ? stored as FloRecordingSettings : {};
}

function viewOf(settings: FloRecordingSettings): FloRecordingView {
  return {
    recordAlone: settings.recordAlone ?? null,
    groups: settings.groups !== undefined ? [...settings.groups] : [...DEFAULT_RECORDING_GROUPS],
    available: RECORDING_GROUPS,
    defaultGroups: DEFAULT_RECORDING_GROUPS,
  };
}

/** Read Flo's switch and groups for these books; a missing switch is off. */
export async function getFloRecordingSettings(db: Firestore, workspaceId: string): Promise<FloRecordingView> {
  const workspace = (await db.collection('workspaces').doc(workspaceId).get()).data() as Record<string, unknown> | undefined;
  if (!workspace) throw new AgentGrantRefused('Workspace not found', 404, 'NOT_FOUND');
  return viewOf(settingsOf(workspace));
}

/** Owner saves Flo's switch. An empty or invalid input is refused by the schema and never turns it on. */
export async function setFloRecordingSettings(
  db: Firestore,
  workspaceId: string,
  actor: { uid: string; email?: string },
  input: FloRecordingSettingInput,
  now = Date.now(),
): Promise<FloRecordingView> {
  await requireWorkspaceOwner(db, workspaceId, actor.uid);
  const ref = db.collection('workspaces').doc(workspaceId);
  const at = new Date(now).toISOString();
  let saved: FloRecordingSettings | undefined;
  await db.runTransaction(async tx => {
    const workspace = (await tx.get(ref)).data() as Record<string, unknown> | undefined;
    if (!workspace) throw new AgentGrantRefused('Workspace not found', 404, 'NOT_FOUND');
    const previousSettings = settingsOf(workspace);
    const previous = previousSettings.recordAlone;
    const currency = bookCurrencyFrom(workspace as never) ?? '';
    if (input.enabled && !currency) throw new AgentGrantRefused('Set the currency of these books first', 409, 'CURRENCY_REQUIRED');
    const nextSwitch = nextAgentRecordingSwitch(previous, input, currency, actor.uid, at);
    const groups = input.groups ? RECORDING_GROUPS.filter(group => input.groups!.includes(group)) : previousSettings.groups;
    const nextSettings: FloRecordingSettings = {
      ...previousSettings,
      recordAlone: nextSwitch,
      ...(groups !== undefined ? { groups: [...groups] } : {}),
    };
    saved = nextSettings;
    tx.update(ref, { floRecording: nextSettings, updatedAt: at });
    const perDay = nextSwitch.askAbovePerDayCents;
    const clientName = 'Flo';
    await writeServerAuditLog({
      workspaceId, uid: actor.uid, ...(actor.email ? { email: actor.email } : {}),
      action: 'FLO_RECORDING_CHANGED', entityType: 'workspace', entityId: workspaceId,
      details: {
        description: `${input.enabled ? 'Turned on' : 'Turned off'} recording alone for "${clientName}"${input.enabled ? `, always asking above ${input.askAboveCents} ${currency}` : ''}`,
        enabled: input.enabled,
        askAboveCents: input.enabled ? input.askAboveCents : previous?.askAboveCents ?? null,
        ...(perDay ? { askAbovePerDayCents: perDay } : {}),
        ...(groups !== undefined ? { groups: [...groups] } : {}),
        currency: input.enabled ? currency : previous?.currency ?? null,
        clientName,
      },
    }, { db, tx });
  });
  return viewOf(saved!);
}

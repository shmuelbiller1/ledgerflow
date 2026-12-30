import { runCommand, ServerCommandError } from './runCommand';
import { guestSession, SAMPLE_UID } from './db/guestDatabase';
import { startupWords } from '../locales/areas/startup';
import { confirmDuplicateOverride } from '../areas/accounting/ui/duplicateConfirmation';

/**
 * One command by name, from a module that is not a React hook.
 *
 * The manifest holds the path, so the call cannot drift from the route the server serves, and the workspace travels
 * in the envelope the way `useCommand` sends it. `workspaceId` is omitted only for a `person`-scoped command — one
 * that acts on the caller's own account, like the profile and the first workspace, which exist before there is a
 * workspace to name.
 *
 * The manifest is imported **on demand**: it is every command's description, and the two callers of this helper are
 * the label actions and the first screen after sign-in. A static import put the whole manifest in the bootstrap
 * chunk and took it from 260 KB to 352 KB; a command name is not worth the first paint.
 */
/** What a command would do, or its refusal; nothing is saved. */
export async function previewNamedCommand(name: string, input: Record<string, unknown>, workspaceId: string): Promise<{ title: string; lines: string[]; counts?: Record<string, number> }> {
  const answer = await runCommand<{ preview: { title: string; lines: string[]; counts?: Record<string, number> } }>({
    path: `/api/v1/commands/${encodeURIComponent(name)}/preview`, method: 'POST', body: { workspaceId, input },
  });
  return answer.preview;
}

export async function runNamedCommand<T = unknown>(
  name: string,
  input: Record<string, unknown>,
  options: { workspaceId?: string; operationId?: string; signal?: AbortSignal } = {},
): Promise<T> {
  try {
    return await runNamedCommandOnce<T>(name, input, options);
  } catch (error) {
    // F-8: a repeated bill or journal entry is refused until the person confirms it is really new.
    if (!confirmDuplicateOverride(error)) throw error;
    return runNamedCommandOnce<T>(name, { ...input, confirmDuplicate: true }, options);
  }
}

async function runNamedCommandOnce<T = unknown>(
  name: string,
  input: Record<string, unknown>,
  options: { workspaceId?: string; operationId?: string; signal?: AbortSignal } = {},
): Promise<T> {
  const { COMMAND_MANIFEST } = await import('../generated/commands');
  const entry = COMMAND_MANIFEST.find(command => command.name === name);
  if (!entry) throw new Error(startupWords.t('commandByName.notRegisteredCommand', { name }));
  // The sample company is browser-local: its commands go through the guest transport, never fetch.
  if (options.workspaceId && guestSession()) {
    const [{ getWorkspaceCommandTransport }, { useLedgerStore }] = await Promise.all([
      import('../services/commandTransportService'),
      import('../stores/useLedgerStore'),
    ]);
    const transport = getWorkspaceCommandTransport(options.workspaceId, guestSession());
    if (transport.kind === 'guest') {
      return await transport.execute(name, input, {
        workspaceId: options.workspaceId, actorUid: SAMPLE_UID, sampleSession: guestSession(),
        homeCurrency: useLedgerStore.getState().baseCurrency,
        ...(options.operationId ? { operationId: options.operationId } : {}),
      }) as T;
    }
  }
  const answer = await runCommand<{ data?: T }>({
    path: entry.runPath,
    method: 'POST',
    ...(options.signal ? { signal: options.signal } : {}),
    body: options.workspaceId ? { workspaceId: options.workspaceId, input } : { input },
    ...(options.operationId ? { headers: { 'Idempotency-Key': options.operationId } } : {}),
  });
  // the route answers `{ status, command, data, replayed }`; a caller wants what the command returned, and
  // reading `.profile` off the envelope (as one did) is silently `undefined`
  return (answer && typeof answer === 'object' && 'data' in answer ? answer.data : answer) as T;
}

/** Run a label command. When it warns that a closed company's former name changes company, ask the person once. */
export async function runLabelCommand<T = unknown>(name: string, input: Record<string, unknown>, options: { workspaceId?: string } = {}): Promise<T> {
  try {
    return await runNamedCommand<T>(name, input, options);
  } catch (error) {
    const body = error instanceof ServerCommandError ? error.body as { code?: string; details?: { confirmDuplicate?: unknown } } | null | undefined : null;
    if (!(error instanceof ServerCommandError) || body?.code !== 'CONFIRM_REQUIRED' || body.details?.confirmDuplicate === true) throw error;
    if (typeof window === 'undefined' || !window.confirm(error.message)) throw error;
    return runNamedCommand<T>(name, { ...input, confirmFormerName: true }, options);
  }
}

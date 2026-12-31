/**
 * The command runner, loaded when a route first runs a command: it brings every command with it, and loading it during
 * router setup would close a cycle through workspaceRoutes. One place says how, so the server file does not carry the same
 * loading line at every route. Each write handler calls the returned executeCommand itself, so the commands-baseline
 * ratchet sees the route as command-run (scripts/commands-baseline.ts).
 */
export const commandRunner = () => import('./commandExecutor');

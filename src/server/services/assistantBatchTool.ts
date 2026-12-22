/**
 * Compatibility re-export: batch tool definitions now live in the one operation service
 * (`agentOperations.ts`) so discovery, batch, editor and replay share the same catalog.
 */
export { proposeBatchInput, proposeBatchTool } from './agentOperations';

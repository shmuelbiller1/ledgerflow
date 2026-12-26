import fs from 'node:fs';
import path from 'node:path';
import { serverSourceFiles } from '../../../scripts/source-sets.mjs';

/**
 * The text of server.ts plus what it was split into (F-01): the shared helpers
 * (src/server/http/serverKit.ts) and every route file it registers on the app
 * (registerXRoutes). Guard tests that look for a route or a check in "the server" read this.
 */
export function serverSource(root = process.cwd()): string {
  const server = fs.readFileSync(path.join(root, 'server.ts'), 'utf8');
  const files = serverSourceFiles(root);
  return [server, ...files.map(f => fs.readFileSync(path.join(root, f), 'utf8'))].join('\n');
}

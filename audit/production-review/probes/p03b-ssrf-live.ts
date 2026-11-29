// P-03-1b: safeFetch reaches a server bound only to 127.0.0.1 when the URL writes loopback as IPv4-mapped IPv6 (PR-016).
// Run: npx tsx audit/production-review/probes/p03b-ssrf-live.ts
import http from 'node:http';
import { safeFetch } from '../../../src/server/utils/safeFetch';
const server = http.createServer((_req, res) => { res.end('INTERNAL-ONLY-SECRET'); });
await new Promise<void>(r => server.listen(0, '127.0.0.1', () => r()));
const port = (server.address() as { port: number }).port;
for (const url of [`http://127.0.0.1:${port}/`, `http://[::ffff:127.0.0.1]:${port}/`]) {
  try { const res = await safeFetch(url); console.log(`${url.padEnd(34)} -> status ${res.status} body ${await res.text()}`); }
  catch (e) { console.log(`${url.padEnd(34)} -> refused: ${(e as Error).message.slice(0, 80)}`); }
}
server.close();

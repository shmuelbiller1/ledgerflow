/**
 * safeFetch decompressed reply limit: callers that read `.json()` cannot make the server buffer an
 * unbounded gzip/deflate/brotli reply whole. The count is on decompressed bytes, not the compressed wire size.
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import zlib from 'node:zlib';
import type { AddressInfo } from 'node:net';
import { MAX_DECOMPRESSED_RESPONSE_BYTES, requestPinned, type SafeTarget } from '../server/utils/safeFetch';

const smallJson = JSON.stringify({ ok: true, text: 'x'.repeat(200) });
const bigJson = JSON.stringify({ ok: true, text: 'x'.repeat(5000) });

const server = http.createServer((req, res) => {
  if (req.url === '/gzip-small') {
    res.writeHead(200, { 'content-type': 'application/json', 'content-encoding': 'gzip' });
    res.end(zlib.gzipSync(smallJson));
    return;
  }
  if (req.url === '/gzip-big') {
    res.writeHead(200, { 'content-type': 'application/json', 'content-encoding': 'gzip' });
    res.end(zlib.gzipSync(bigJson));
    return;
  }
  res.writeHead(404);
  res.end();
});

const ready = new Promise<number>(resolve => server.listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port)));
after(() => new Promise<void>(resolve => server.close(() => resolve())));

function target(port: number, path: string): SafeTarget {
  return { url: new URL(`http://api.unresolvable.invalid:${port}${path}`), address: '127.0.0.1', family: 4 };
}

test('a compressed JSON reply under the cap still parses normally', async () => {
  const res = await requestPinned(target(await ready, '/gzip-small'), {}, undefined, 1024);
  assert.deepEqual(await res.json(), JSON.parse(smallJson));
});

test('a decompressed JSON reply over the cap rejects instead of buffering it whole', async () => {
  const res = await requestPinned(target(await ready, '/gzip-big'), {}, undefined, 1024);
  await assert.rejects(() => res.json(), /safeFetch: decompressed response body exceeds 1024 bytes/);
});

test('the default decompressed reply cap is 10 MiB', () => {
  assert.equal(MAX_DECOMPRESSED_RESPONSE_BYTES, 10 * 1024 * 1024);
});

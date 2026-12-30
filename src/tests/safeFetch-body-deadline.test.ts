import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import zlib from 'node:zlib';
import test from 'node:test';
import { requestPinned, withBodyDeadline } from '../server/utils/safeFetch';

test('the response body keeps the request deadline and ends when it passes', async () => {
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.write('{"partial":');
    // Headers and one chunk arrive, then the upstream stops sending without closing.
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 120);
  try {
    const response = await requestPinned({
      url: new URL(`http://127.0.0.1:${port}/stall`),
      address: '127.0.0.1',
      family: 4,
    }, {}, controller.signal);
    const guarded = withBodyDeadline(response, () => clearTimeout(timeoutId));
    const reading = guarded.text().then(() => 'finished', () => 'rejected');
    const outcome = await Promise.race([
      reading,
      new Promise<string>(resolve => setTimeout(() => resolve('hung'), 1500)),
    ]);
    assert.equal(outcome, 'rejected', 'the body read ends when the deadline passes');
  } finally {
    clearTimeout(timeoutId);
    server.closeAllConnections?.();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

test('a stalled compressed response body also ends when the deadline passes', async () => {
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'application/json', 'content-encoding': 'gzip' });
    const gzip = zlib.createGzip();
    gzip.pipe(res);
    gzip.write('{"partial":');
    // The gzip stream is not ended: its headers and first bytes arrive, then it stalls.
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 120);
  try {
    const response = await requestPinned({
      url: new URL(`http://127.0.0.1:${port}/stall-gzip`),
      address: '127.0.0.1',
      family: 4,
    }, {}, controller.signal);
    const guarded = withBodyDeadline(response, () => clearTimeout(timeoutId));
    const reading = guarded.text().then(() => 'finished', () => 'rejected');
    const outcome = await Promise.race([
      reading,
      new Promise<string>(resolve => setTimeout(() => resolve('hung'), 1500)),
    ]);
    assert.equal(outcome, 'rejected', 'the compressed body read ends when the deadline passes');
  } finally {
    clearTimeout(timeoutId);
    server.closeAllConnections?.();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

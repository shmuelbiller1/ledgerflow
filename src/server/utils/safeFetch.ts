import { assertOutsideCommandStage } from '../db/pg/commandStage';
import { assertRouteEffect } from '../../areas/platform/server';
import { errorMessage } from '../auth/requestUser';
import dns from 'node:dns/promises';
import net from 'node:net';
import http from 'node:http';
import https from 'node:https';
import zlib from 'node:zlib';
import { Readable, Transform } from 'node:stream';

/** Resolves a hostname to every address it has (dns.lookup with all: true). Injectable for tests. */
export type HostResolver = (hostname: string) => Promise<Array<{ address: string; family: number }>>;

export interface SafeFetchOptions extends RequestInit {
  allowedHostnames?: string[];
  timeoutMs?: number;
  /** Largest decompressed reply body in bytes. Defaults to 10 MiB; a larger `.json()` read rejects. */
  maxResponseBytes?: number;
  /** Tests only: replaces DNS. The answer is checked once and the connection is pinned to it. */
  resolver?: HostResolver;
}

/** Largest decompressed reply accepted by safeFetch (bytes). */
export const MAX_DECOMPRESSED_RESPONSE_BYTES = 10 * 1024 * 1024;

/** The checked destination: the URL plus the one address the connection will be made to. */
export interface SafeTarget {
  url: URL;
  address: string;
  family: 4 | 6;
}

const systemResolver: HostResolver = hostname => dns.lookup(hostname, { all: true });

/**
 * Checks if an IPv4 address is in a private, loopback, link-local, or reserved range.
 */
export function isPrivateOrReservedIPv4(ip: string): boolean {
  const parts = ip.split('.').map(p => Number.parseInt(p, 10));
  if (parts.length !== 4 || parts.some(p => Number.isNaN(p) || p < 0 || p > 255)) {
    return true; // Invalid IP is treated as unsafe
  }

  const [a, b] = parts;

  // 0.0.0.0/8 (Current network)
  if (a === 0) return true;

  // 127.0.0.0/8 (Loopback)
  if (a === 127) return true;

  // 10.0.0.0/8 (Private)
  if (a === 10) return true;

  // 172.16.0.0/12 (Private: 172.16.0.0 – 172.31.255.255)
  if (a === 172 && b >= 16 && b <= 31) return true;

  // 192.168.0.0/16 (Private)
  if (a === 192 && b === 168) return true;

  // 169.254.0.0/16 (Link-local / Cloud Metadata Server 169.254.169.254)
  if (a === 169 && b === 254) return true;

  // 100.64.0.0/10 (Shared Address Space / CGNAT)
  if (a === 100 && b >= 64 && b <= 127) return true;

  // 192.0.0.0/24 (IETF Protocol Assignments)
  if (a === 192 && b === 0 && parts[2] === 0) return true;

  // 198.18.0.0/15 (Network Benchmark Tests)
  if (a === 198 && (b === 18 || b === 19)) return true;

  // 224.0.0.0/4 (Multicast)
  if (a >= 224 && a <= 239) return true;

  // 240.0.0.0/4 (Reserved / Future Use)
  if (a >= 240) return true;

  // 255.255.255.255 (Broadcast)
  if (ip === '255.255.255.255') return true;

  return false;
}

/** An IPv6 address as its 8 numeric hextets (a trailing dotted IPv4 counts as two), or null if malformed. */
function expandIPv6(address: string): number[] | null {
  let text = address.replace(/^\[|\]$/g, '').split('%')[0];
  const dotted = text.match(/^(.*:)(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
  if (dotted) {
    const bytes = dotted.slice(2).map(Number);
    if (bytes.some(b => b > 255)) return null;
    text = `${dotted[1]}${((bytes[0] << 8) | bytes[1]).toString(16)}:${((bytes[2] << 8) | bytes[3]).toString(16)}`;
  }
  const halves = text.split('::');
  if (halves.length > 2) return null;
  const part = (s: string) => (s === '' ? [] : s.split(':'));
  const head = part(halves[0]);
  const tail = halves.length === 2 ? part(halves[1]) : [];
  const fill = halves.length === 2 ? 8 - head.length - tail.length : 0;
  if (fill < 0 || (halves.length === 1 && head.length !== 8)) return null;
  const groups = [...head, ...Array<string>(fill).fill('0'), ...tail];
  if (groups.length !== 8 || groups.some(g => !/^[0-9a-f]{1,4}$/.test(g))) return null;
  return groups.map(g => Number.parseInt(g, 16));
}

/**
 * PR-016: only public internet addresses pass. IPv6 hands those out from 2000::/3, so everything outside it
 * (loopback, unspecified, unique local, link-local, site-local, multicast, and ranges not in use) is refused
 * without a list to keep up to date. Inside it, the special ranges are refused too. An IPv6 address can also
 * carry an IPv4 one, which the URL parser writes as hex, so that part is read from the expanded groups and
 * judged as IPv4.
 */
export function isPrivateOrReservedIPv6(ip: string): boolean {
  const hextets = expandIPv6(ip.toLowerCase().trim());
  if (!hextets) return true; // not a parseable IPv6 address: refuse rather than guess
  const v4At = (i: number) => `${hextets[i] >> 8}.${hextets[i] & 255}.${hextets[i + 1] >> 8}.${hextets[i + 1] & 255}`;
  const zeros = (from: number, to: number) => hextets.slice(from, to).every(h => h === 0);

  if (zeros(0, 5) && hextets[5] === 0xffff) return isPrivateOrReservedIPv4(v4At(6)); // IPv4-mapped ::ffff:0:0/96
  if (zeros(0, 6)) return isPrivateOrReservedIPv4(v4At(6)); // IPv4-compatible ::/96, with :: and ::1
  // NAT64 64:ff9b::/96. Its local-use sibling 64:ff9b:1::/48 is a private network and falls through to the refusal.
  if (hextets[0] === 0x64 && hextets[1] === 0xff9b && zeros(2, 6)) return isPrivateOrReservedIPv4(v4At(6));

  if ((hextets[0] & 0xe000) !== 0x2000) return true; // outside 2000::/3
  if (hextets[0] === 0x2002) return isPrivateOrReservedIPv4(v4At(1)); // 6to4 2002::/16
  if (hextets[0] === 0x2001 && hextets[1] < 0x200) return true; // 2001::/23, protocol use (Teredo, ORCHID, benchmarks)
  if (hextets[0] === 0x2001 && hextets[1] === 0xdb8) return true; // documentation
  if (hextets[0] === 0x3fff && hextets[1] < 0x1000) return true; // documentation 3fff::/20
  return false;
}

/**
 * Validates a target URL, resolves its host once and checks every address it resolves to.
 * Returns the address the connection must use (AUD-11: the checked address is the one connected to).
 * Throws if the URL resolves to an internal/private/loopback/cloud metadata IP.
 */
export async function resolveSafeTarget(
  urlString: string,
  allowedHostnames?: string[],
  resolver: HostResolver = systemResolver,
): Promise<SafeTarget> {
  let url: URL;
  try {
    url = new URL(urlString);
  } catch (err) {
    throw new Error(`Invalid URL: ${urlString}`, { cause: err });
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error(`Forbidden protocol: ${url.protocol}. Only http: and https: are permitted.`);
  }

  const hostname = url.hostname.toLowerCase();

  // Check against optional allowlist
  if (allowedHostnames && allowedHostnames.length > 0) {
    const isAllowed = allowedHostnames.some(allowed =>
      hostname === allowed.toLowerCase() || hostname.endsWith(`.${allowed.toLowerCase()}`)
    );
    if (!isAllowed) {
      throw new Error(`Hostname '${hostname}' is not in the allowed destinations list.`);
    }
  }

  // Quick check for literal localhost / metadata hostnames
  if (hostname === 'localhost' || hostname.endsWith('.localhost') || hostname === 'metadata.google.internal') {
    throw new Error(`SSRF Prevention: Access to localhost or metadata services is strictly forbidden.`);
  }

  // Check if hostname is an IP literal (URL keeps IPv6 literals in brackets)
  const literal = hostname.replace(/^\[|\]$/g, '');
  const isIP = net.isIP(literal);
  if (isIP === 4) {
    if (isPrivateOrReservedIPv4(literal)) {
      throw new Error(`SSRF Prevention: Access to private/reserved IP (${literal}) is strictly forbidden.`);
    }
    return { url, address: literal, family: 4 };
  } else if (isIP === 6) {
    if (isPrivateOrReservedIPv6(literal)) {
      throw new Error(`SSRF Prevention: Access to private/reserved IPv6 (${literal}) is strictly forbidden.`);
    }
    return { url, address: literal, family: 6 };
  }

  // Resolve DNS once and verify all underlying IP addresses
  let pinned: SafeTarget | null = null;
  try {
    const lookupResults = await resolver(hostname);
    if (!lookupResults || lookupResults.length === 0) {
      throw new Error(`Unable to resolve host: ${hostname}`);
    }

    for (const record of lookupResults) {
      if (record.family === 4) {
        if (isPrivateOrReservedIPv4(record.address)) {
          throw new Error(`SSRF Prevention: Host ${hostname} resolves to forbidden IP ${record.address}.`);
        }
      } else if (record.family === 6) {
        if (isPrivateOrReservedIPv6(record.address)) {
          throw new Error(`SSRF Prevention: Host ${hostname} resolves to forbidden IPv6 ${record.address}.`);
        }
      } else {
        throw new Error(`SSRF Prevention: Host ${hostname} resolves to an unrecognized address ${record.address}.`);
      }
      pinned ??= { url, address: record.address, family: record.family === 6 ? 6 : 4 };
    }
  } catch (err) {
    if (errorMessage(err).includes('SSRF Prevention')) {
      throw err;
    }
    throw new Error(`DNS resolution failed for host ${hostname}: ${errorMessage(err)}`, { cause: err });
  }

  return pinned!;
}

/**
 * Validates a target URL and checks DNS resolution to prevent SSRF attacks.
 * Throws an Error if the URL resolves to an internal/private/loopback/cloud metadata IP.
 */
export async function validateSafeUrl(urlString: string, allowedHostnames?: string[], resolver?: HostResolver): Promise<URL> {
  return (await resolveSafeTarget(urlString, allowedHostnames, resolver)).url;
}

type LookupCallback = (err: NodeJS.ErrnoException | null, address: string | Array<{ address: string; family: number }>, family?: number) => void;

/**
 * A socket `lookup` that never asks DNS again: it answers with the address that was checked,
 * and only for the hostname that was checked.
 */
export function pinnedLookup(target: SafeTarget) {
  const expected = target.url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  return (hostname: string, options: { all?: boolean } | number | undefined, callback: LookupCallback): void => {
    if (hostname.toLowerCase() !== expected) {
      callback(Object.assign(new Error(`SSRF Prevention: unexpected lookup for ${hostname}.`), { code: 'ENOTFOUND' }), '');
      return;
    }
    if (typeof options === 'object' && options?.all) callback(null, [{ address: target.address, family: target.family }]);
    else callback(null, target.address, target.family);
  };
}

/** Options for http(s).request: the original hostname (Host header, TLS SNI and certificate check) on the pinned address. */
export function pinnedRequestOptions(target: SafeTarget, method: string, headers: Record<string, string>): https.RequestOptions {
  const { url } = target;
  const hostname = url.hostname.replace(/^\[|\]$/g, '');
  return {
    protocol: url.protocol,
    hostname,
    port: url.port || (url.protocol === 'https:' ? 443 : 80),
    path: `${url.pathname}${url.search}`,
    method,
    headers,
    lookup: pinnedLookup(target) as unknown as net.LookupFunction,
    agent: false,
    ...(url.protocol === 'https:' && !net.isIP(hostname) ? { servername: hostname } : {}),
  };
}

function requestBody(body: RequestInit['body']): Buffer | undefined {
  if (body == null) return undefined;
  if (typeof body === 'string') return Buffer.from(body);
  if (body instanceof URLSearchParams) return Buffer.from(body.toString());
  if (body instanceof ArrayBuffer) return Buffer.from(body);
  if (ArrayBuffer.isView(body)) return Buffer.from(body.buffer, body.byteOffset, body.byteLength);
  throw new Error('safeFetch: unsupported request body type (use a string, URLSearchParams or bytes).');
}

function decoded(res: http.IncomingMessage): Readable {
  const encoding = String(res.headers['content-encoding'] || '').toLowerCase();
  const decoder = encoding === 'gzip' || encoding === 'x-gzip' ? zlib.createGunzip()
    : encoding === 'deflate' ? zlib.createInflate()
      : encoding === 'br' ? zlib.createBrotliDecompress() : null;
  if (!decoder) return res;
  // A compressed stream can stall after its headers: forward the source ending to the decoder so a
  // body read rejects when the request is aborted instead of waiting on the decoder forever.
  res.on('error', err => decoder.destroy(err));
  res.on('aborted', () => decoder.destroy(new Error('safeFetch: response stream ended before the body completed.')));
  res.on('close', () => {
    if (!res.complete) decoder.destroy(new Error('safeFetch: response stream closed before the body completed.'));
  });
  res.pipe(decoder);
  return decoder;
}

/** Counts decompressed bytes so a large JSON reply cannot be buffered whole by `.json()`. */
function limitedDecoded(res: http.IncomingMessage, maxResponseBytes: number): Readable {
  const source = decoded(res);
  const cap = Number.isFinite(maxResponseBytes) && maxResponseBytes > 0
    ? Math.floor(maxResponseBytes)
    : MAX_DECOMPRESSED_RESPONSE_BYTES;
  let total = 0;
  const limiter = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      total += chunk.length;
      if (total > cap) {
        callback(new Error(`safeFetch: decompressed response body exceeds ${cap} bytes.`));
        return;
      }
      callback(null, chunk);
    },
  });
  source.on('error', err => limiter.destroy(err));
  // destroying the decoder alone leaves the reply it reads from open, so close that too
  limiter.on('error', () => { source.destroy(); res.destroy(); });
  limiter.on('close', () => source.destroy());
  source.pipe(limiter);
  return limiter;
}

/** Sends the request to the pinned address. Does not validate: call resolveSafeTarget first. */
export function requestPinned(target: SafeTarget, init: RequestInit = {}, signal?: AbortSignal, maxResponseBytes = MAX_DECOMPRESSED_RESPONSE_BYTES): Promise<Response> {
  const headers: Record<string, string> = {};
  new Headers(init.headers).forEach((value, key) => { headers[key] = value; });
  headers['accept-encoding'] ??= 'gzip, deflate, br';
  const payload = requestBody(init.body);
  if (payload) headers['content-length'] = String(payload.length);
  const method = (init.method || 'GET').toUpperCase();
  const transport = target.url.protocol === 'https:' ? https : http;

  return new Promise<Response>((resolve, reject) => {
    const req = transport.request(pinnedRequestOptions(target, method, headers), res => {
      const status = res.statusCode || 0;
      if (status >= 300 && status < 400 && res.headers.location) {
        res.resume();
        reject(new Error(`safeFetch: redirect to ${res.headers.location} refused (redirects are not followed).`));
        return;
      }
      const responseHeaders = new Headers();
      for (const [key, value] of Object.entries(res.headers)) {
        if (value === undefined || key === 'content-encoding' || key === 'content-length') continue;
        for (const v of Array.isArray(value) ? value : [value]) responseHeaders.append(key, v);
      }
      const noBody = method === 'HEAD' || status === 204 || status === 304;
      if (noBody) res.resume();
      const stream = noBody ? null : Readable.toWeb(limitedDecoded(res, maxResponseBytes)) as ReadableStream<Uint8Array>;
      try {
        resolve(new Response(stream, { status, statusText: res.statusMessage, headers: responseHeaders }));
      } catch (err) {
        reject(err);
      }
    });
    const onAbort = () => req.destroy(new Error(`safeFetch: request to ${target.url.host} timed out.`));
    if (signal?.aborted) onAbort();
    signal?.addEventListener('abort', onAbort, { once: true });
    req.on('error', reject);
    req.on('close', () => signal?.removeEventListener('abort', onAbort));
    req.end(payload);
  });
}

/**
 * SSRF-Safe HTTP Fetch wrapper.
 * Rejects access to internal metadata, loopback and private networks, connects to the exact
 * address that was checked (no second DNS lookup) and refuses redirects.
 */
export async function safeFetch(inputUrl: string, options: SafeFetchOptions = {}): Promise<Response> {
  assertOutsideCommandStage('Network calls must run after the command has committed');
  await assertRouteEffect({ kind: 'external', target: 'http' });
  const { allowedHostnames, timeoutMs = 10000, maxResponseBytes = MAX_DECOMPRESSED_RESPONSE_BYTES, resolver, ...fetchOptions } = options;

  const target = await resolveSafeTarget(inputUrl, allowedHostnames, resolver);

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
  const response = await requestPinned(target, fetchOptions, controller.signal, maxResponseBytes).catch(err => {
    clearTimeout(timeoutId);
    throw err;
  });
  return withBodyDeadline(response, () => clearTimeout(timeoutId));
}

/**
 * Keeps a request's deadline alive until its response body ends or is cancelled. The caller's
 * timer aborts the underlying request; this wrapper clears the timer on finish and turns the
 * stream error caused by the abort into an error on the body read.
 */
export function withBodyDeadline(response: Response, clearDeadline: () => void): Response {
  if (!response.body) {
    clearDeadline();
    return response;
  }
  const reader = response.body.getReader();
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const step = await reader.read();
        if (step.done) {
          clearDeadline();
          controller.close();
          return;
        }
        controller.enqueue(step.value);
      } catch (err) {
        clearDeadline();
        controller.error(err);
      }
    },
    async cancel(reason) {
      clearDeadline();
      await reader.cancel(reason).catch(() => {});
    },
  });
  return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });
}

export interface BoundedResponseReadOptions {
  maxBytes?: number;
  timeoutMs?: number;
}

/**
 * Reads up to `maxBytes` of a `Response` body under a strict `timeoutMs` wall-clock deadline,
 * cancelling the underlying stream immediately when either limit is reached so slowloris or
 * oversized upstream bodies cannot stall post-commit workers or exhaust memory.
 */
export async function readBoundedResponseText(
  response: Response,
  options: BoundedResponseReadOptions = {},
): Promise<{ text: string; truncated: boolean; timedOut: boolean }> {
  const maxBytes = Math.max(1, options.maxBytes ?? 2048);
  const timeoutMs = Math.max(1, options.timeoutMs ?? 3000);
  if (!response.body) return { text: '', truncated: false, timedOut: false };

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  let truncated = false;
  let timedOut = false;
  let timerId: ReturnType<typeof setTimeout> | undefined;

  const deadline = new Promise<{ done: true; value: undefined }>(resolve => {
    timerId = setTimeout(() => {
      timedOut = true;
      void reader.cancel('Response body deadline exceeded').catch(() => {});
      resolve({ done: true, value: undefined });
    }, timeoutMs);
  });

  try {
    while (totalBytes < maxBytes && !timedOut) {
      const step = await Promise.race([
        reader.read().catch(() => ({ done: true as const, value: undefined })),
        deadline,
      ]);
      if (step.done || !step.value) break;
      const remaining = maxBytes - totalBytes;
      if (step.value.byteLength >= remaining) {
        chunks.push(step.value.subarray(0, remaining));
        totalBytes += remaining;
        truncated = true;
        void reader.cancel('Response body byte cap reached').catch(() => {});
        break;
      }
      chunks.push(step.value);
      totalBytes += step.value.byteLength;
    }
  } finally {
    if (timerId !== undefined) clearTimeout(timerId);
  }

  const merged = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  const text = new TextDecoder('utf-8', { fatal: false }).decode(merged);
  return { text, truncated, timedOut };
}


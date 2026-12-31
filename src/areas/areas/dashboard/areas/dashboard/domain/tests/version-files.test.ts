import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { FILES_CACHE, keepOwnFiles, pageIsNewest, type VersionFiles } from '../lib/versionFiles';
import { endGuestDatabase, startGuestDatabase } from '../lib/db/guestDatabase';
import { installGuestNetworkGuard } from '../lib/guestNetwork';

/** The browser's file store and a server that only has the newest version, as after a deploy. */
function world() {
  const stores = new Map<string, Map<string, Response>>();
  const at = (request: RequestInfo | URL) => new URL(typeof request === 'string' ? request : (request as Request).url, 'https://books.test').href;
  const caches = {
    open: async (name: string) => {
      const store = stores.get(name) ?? new Map<string, Response>();
      stores.set(name, store);
      return {
        match: async (request: RequestInfo) => store.get(at(request))?.clone(),
        put: async (request: RequestInfo, response: Response) => { store.set(at(request), response); },
        delete: async (request: RequestInfo) => store.delete(at(request)),
        keys: async () => [...store.keys()].map(url => new Request(url)),
      } as unknown as Cache;
    },
  };
  let live: VersionFiles = { app: '', files: [] };
  const asked: string[] = [];
  const fetch = async (url: string) => {
    asked.push(url);
    if (url === '/asset-list.json') return new Response(JSON.stringify(live));
    return live.files.includes(url) ? new Response('code', { headers: { 'content-type': 'text/javascript' } }) : new Response('gone', { status: 404 });
  };
  return {
    asked, caches,
    deploy: (version: string) => { live = { app: `/assets/app-${version}.js`, files: [`/assets/app-${version}.js`, `/assets/Sales-${version}.js`, '/assets/same.js'] }; },
    open: (version: string) => ({ caches, fetch, ownApp: `/assets/app-${version}.js` }),
    files: () => [...(stores.get(FILES_CACHE)?.keys() ?? [])].map(url => new URL(url).pathname).sort(),
  };
}

test('a tab keeps every file of its own version, also after a new version removed them from the server', async () => {
  const w = world();
  w.deploy('a');
  assert.equal(await keepOwnFiles(w.open('a')), 'kept');
  w.deploy('b');
  assert.equal(await keepOwnFiles(w.open('b')), 'kept');
  assert.deepEqual(w.files(), ['/assets/Sales-a.js', '/assets/Sales-b.js', '/assets/app-a.js', '/assets/app-b.js', '/assets/same.js']);
  assert.equal(w.asked.filter(url => url === '/assets/same.js').length, 1, 'a file both versions have is read once');
});

test('only the files of the last three versions stay', async () => {
  const w = world();
  for (const version of ['a', 'b', 'c', 'd']) { w.deploy(version); await keepOwnFiles(w.open(version)); }
  assert.deepEqual(w.files().filter(file => file.includes('Sales')), ['/assets/Sales-b.js', '/assets/Sales-c.js', '/assets/Sales-d.js']);
});

test('a page never keeps the files of another version, and says when files could not be read', async () => {
  const w = world();
  w.deploy('b');
  assert.equal(await keepOwnFiles(w.open('a')), 'not this version');
  assert.deepEqual(w.files(), []);
  const broken = { ...w.open('b'), fetch: async (url: string) => (url === '/asset-list.json' ? w.open('b').fetch(url) : new Response('<html>', { headers: { 'content-type': 'text/html' } })) };
  assert.equal(await keepOwnFiles(broken), 'incomplete');
  assert.deepEqual(w.files(), [], 'a page in place of a script is never kept as one');
});

test('the page knows whether it is the newest version', async () => {
  const w = world();
  w.deploy('b');
  assert.equal(await pageIsNewest(w.open('b')), true);
  assert.equal(await pageIsNewest(w.open('a')), false);
  assert.equal(await pageIsNewest({ ownApp: '/assets/app-b.js', fetch: async () => { throw new Error('offline'); } }), false);
});

test('the sample company may read the program files and still sends nothing anywhere', async () => {
  const sent: string[] = [];
  const target = { fetch: async (url: string) => { sent.push(url); return new Response('{}'); } } as unknown as typeof globalThis;
  startGuestDatabase();
  try {
    installGuestNetworkGuard(target);
    await target.fetch('/asset-list.json');
    await target.fetch('/assets/Sales-a.js');
    for (const [url, init] of [['/api/v1/workspaces', undefined], ['/assets/../api/x.js', undefined], ['https://other.test/assets/a.js', undefined], ['/assets/a.js', { method: 'POST' }], ['/asset-list.json?x=1', undefined]] as const) {
      await assert.rejects(async () => target.fetch(url, init), url);
    }
    assert.deepEqual(sent, ['/asset-list.json', '/assets/Sales-a.js']);
  } finally {
    endGuestDatabase();
  }
});

test('the build lets the newest page through and keeps three versions of files', () => {
  const config = readFileSync('vite.config.ts', 'utf8');
  assert.match(config, /directoryIndex: null/, 'the address `/` must come from the server, or a reload after a deploy gives the old version');
  assert.match(config, /clientsClaim: true/);
  assert.ok(config.includes(`cacheName: '${FILES_CACHE}'`), 'the service worker reads the files where the page keeps them');
});

test('a change to notes, tests or database files alone makes no new version of the site', () => {
  const { ignoreCommand } = JSON.parse(readFileSync('vercel.json', 'utf8')) as { ignoreCommand: string };
  assert.ok(ignoreCommand.length <= 256, 'Vercel takes at most 256 characters');
  const repo = mkdtempSync(join(tmpdir(), 'skip-'));
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@books.test', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], { cwd: repo, encoding: 'utf8' }).trim();
  const commit = (file: string) => {
    mkdirSync(dirname(join(repo, file)), { recursive: true });
    writeFileSync(join(repo, file), String(Math.random()));
    git('add', '-A'); git('commit', '-qm', file);
    return git('rev-parse', 'HEAD');
  };
  /** Vercel: 0 = no new version, 1 = build it. */
  const answer = (previous: string, now: string) => spawnSync('sh', ['-c', ignoreCommand], { cwd: repo, env: { ...process.env, VERCEL_GIT_PREVIOUS_SHA: previous, VERCEL_GIT_COMMIT_SHA: now } }).status;
  try {
    git('init', '-q');
    const start = commit('src/main.tsx');
    let last = start;
    for (const file of ['docs/PLAN.md', 'supabase/migrations/1.sql', 'src/tests/a.test.ts', 'e2e/a.spec.ts', '.github/workflows/ci.yml', 'CLAUDE.md']) last = commit(file);
    assert.equal(answer(start, last), 0);
    assert.equal(answer(last, last), 1, 'the same version deployed again by hand, for example after a changed setting, is built');
    assert.equal(answer('', last), 1, 'no version before: build');
    assert.equal(answer('0'.repeat(40), last), 1, 'a version before that cannot be found: build');
    for (const file of ['assistant/SYSTEM_PROMPT.md', 'src/lib/a.ts', 'package.json', 'vercel.json']) {
      const before = last;
      last = commit(file);
      assert.equal(answer(before, last), 1, file);
    }
  } finally { rmSync(repo, { recursive: true, force: true }); }
});

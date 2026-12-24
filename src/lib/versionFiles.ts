/**
 * A tab goes on working after a new version goes live. The server only has the newest version's files, and most screens
 * are loaded when they are opened, so an open tab of the version before could not open a screen it had not shown yet
 * (owner, 24 Dec: "it's all stuck to work till then"). Shortly after the page is shown, all files of its own version are
 * kept in the browser. The service worker (vite.config.ts) reads them from there.
 */
export const FILES_CACHE = 'ledgerflow-hashed-assets-v2';
const VERSIONS_CACHE = 'ledgerflow-versions';
const VERSIONS_KEY = '/versions.json';
/** Tabs of this many versions can be open side by side. */
const VERSIONS_KEPT = 3;
const AT_ONCE = 4;

/** `asset-list.json`, written by the build: the version's first script and every script and style of it. */
export interface VersionFiles { app: string; files: string[] }

export interface VersionFilesEnvironment {
  caches: Pick<CacheStorage, 'open'>;
  fetch: (url: string, init?: RequestInit) => Promise<Response>;
  /** The first script of the page that is open, e.g. `/assets/app-abc.js`. */
  ownApp: string | null;
}

function ownApp(): string | null {
  const script = document.querySelector<HTMLScriptElement>('script[type="module"][src*="/assets/app-"]');
  return script ? new URL(script.src, location.href).pathname : null;
}

/** The files of the version the server has now; null when it cannot be read. */
async function newestVersion(env: Pick<VersionFilesEnvironment, 'fetch'>): Promise<VersionFiles | null> {
  try {
    const response = await env.fetch('/asset-list.json', { cache: 'no-store' });
    if (!response.ok) return null;
    const list = await response.json() as Partial<VersionFiles>;
    return typeof list.app === 'string' && Array.isArray(list.files) && list.files.every(file => typeof file === 'string') ? { app: list.app, files: list.files } : null;
  } catch { return null; }
}

/** Is the page that is open the version the server has now? False when that cannot be told. */
export async function pageIsNewest(env?: Pick<VersionFilesEnvironment, 'fetch' | 'ownApp'>): Promise<boolean> {
  const { ownApp: own, fetch: read } = env ?? { ownApp: ownApp(), fetch: (url: string, init?: RequestInit) => fetch(url, init) };
  return own !== null && (await newestVersion({ fetch: read }))?.app === own;
}

/** Keeps every file of the open page's version, and lets go of the files of versions no tab is likely to use. */
export async function keepOwnFiles(env: VersionFilesEnvironment): Promise<'kept' | 'not this version' | 'incomplete'> {
  const newest = await newestVersion(env);
  // a new version went live in the seconds since the page was loaded: its files are not this page's
  if (!newest || newest.app !== env.ownApp) return 'not this version';
  const versions = await env.caches.open(VERSIONS_CACHE);
  const known = await versions.match(VERSIONS_KEY).then(found => found?.json() as Promise<VersionFiles[]> | undefined).catch(() => undefined);
  const recent = [newest, ...(Array.isArray(known) ? known : []).filter(version => version.app !== newest.app)].slice(0, VERSIONS_KEPT);
  await versions.put(VERSIONS_KEY, new Response(JSON.stringify(recent), { headers: { 'Content-Type': 'application/json' } }));

  const cache = await env.caches.open(FILES_CACHE);
  const used = new Set(recent.flatMap(version => version.files));
  const kept = new Set<string>();
  for (const request of await cache.keys()) {
    const path = new URL(request.url).pathname;
    if (used.has(path)) kept.add(path);
    else if (/^\/assets\/.+\.(?:js|css)$/.test(path)) await cache.delete(request);
  }
  const missing = newest.files.filter(file => !kept.has(file));
  let failed = 0;
  const worker = async () => {
    for (let file = missing.shift(); file; file = missing.shift()) {
      try {
        const response = await env.fetch(file);
        // a page in place of the script means the file is gone
        if (response.ok && !(response.headers.get('content-type') || '').includes('text/html')) await cache.put(file, response);
        else failed++;
      } catch { failed++; }
      // offline, or the version was replaced while its files were being read: the rest would fail as well
      if (failed > 5) return;
    }
  };
  await Promise.all(Array.from({ length: AT_ONCE }, worker));
  return failed ? 'incomplete' : 'kept';
}

/** Starts once the first screen has had time to load. Not for people who asked their browser to save data. */
export function keepOwnFilesSoon(delayMs = 8_000): void {
  if (typeof caches === 'undefined' || !('serviceWorker' in navigator)) return;
  const own = ownApp();
  const connection = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection;
  if (!own || connection?.saveData) return;
  setTimeout(() => {
    const keep = () => keepOwnFiles({ caches, fetch: (url, init) => fetch(url, init), ownApp: own });
    // two tabs opened together read the files once
    void (navigator.locks ? navigator.locks.request('ledgerflow-version-files', keep) : keep()).catch(error => { console.warn('The files of this version could not be kept:', error); });
  }, delayMs);
}

/** Enumerate the real Express registrations without listening, sending requests, or using a real DB. */
import express from 'express';

export interface RuntimeRoute { method: string; path: string }
interface Layer { route?: { path: unknown; methods: Record<string, boolean> }; handle?: RouterStack }
interface RouterStack { stack?: Layer[] }
type Use = (this: unknown, ...args: unknown[]) => unknown;

/** Parent-aware mounts avoid inventing cross-product URLs when a child is mounted in several parents. */
export async function enumerateRoutes(build: () => Promise<express.Express>): Promise<RuntimeRoute[]> {
  const mounts = new Map<unknown, Map<unknown, string[]>>();
  const note = (parent: unknown, args: unknown[]) => {
    const first = args[0];
    let paths: string[];
    if (typeof first === 'string') paths = [first];
    else if (Array.isArray(first) && first.length > 0 && first.every(x => typeof x === 'string')) paths = first as string[];
    else if (typeof first === 'function') paths = [''];
    else throw new Error('Unresolved non-string mount path; extend the inventory enumerator');
    for (const child of args.flat(Infinity)) {
      if (typeof child !== 'function' || !Array.isArray((child as RouterStack).stack)) continue;
      const children = mounts.get(parent) ?? new Map<unknown, string[]>();
      mounts.set(parent, children);
      children.set(child, [...(children.get(child) ?? []), ...paths]);
    }
  };
  const application = express.application as unknown as { use: Use };
  let routerPrototype = Object.getPrototypeOf(express.Router()) as { use: Use };
  // Router() returns a callable with an instance-specific prototype above the shared method owner.
  while (!Object.hasOwn(routerPrototype, 'use')) routerPrototype = Object.getPrototypeOf(routerPrototype) as { use: Use };
  const appUse = application.use;
  const routerUse = routerPrototype.use;
  application.use = function (...args) { note(this, args); return appUse.apply(this, args); };
  routerPrototype.use = function (...args) { note(this, args); return routerUse.apply(this, args); };
  let app: express.Express;
  try { app = await build(); }
  finally { application.use = appUse; routerPrototype.use = routerUse; }
  const found: RuntimeRoute[] = [];
  const walk = (router: RouterStack, prefix: string, ancestors: Set<RouterStack>) => {
    if (ancestors.has(router)) throw new Error(`Cyclic router mount at ${prefix}`);
    const next = new Set([...ancestors, router]);
    for (const layer of router.stack ?? []) {
      if (layer.route) {
        for (const local of Array.isArray(layer.route.path) ? layer.route.path : [layer.route.path]) {
          if (typeof local !== 'string') throw new Error(`Unresolved non-string route at ${prefix}; extend the inventory enumerator`);
          for (const method of Object.keys(layer.route.methods)) {
            found.push({ method: method.toUpperCase(), path: (prefix + local).replace(/\/+/g, '/') });
          }
        }
      } else if (layer.handle?.stack) {
        const paths = mounts.get(router)?.get(layer.handle);
        if (!paths) throw new Error(`Missing router mount evidence at ${prefix}: ${String((layer.handle as { name?: string }).name)}; parent mounts=${mounts.get(router)?.size ?? 0}`);
        for (const mount of paths) walk(layer.handle, prefix + mount, next);
      }
    }
  };
  walk((app as unknown as { router: RouterStack }).router, '', new Set());
  return [...new Map(found.map(route => [`${route.method} ${route.path}`, route])).values()]
    .sort((a, b) => `${a.path} ${a.method}` < `${b.path} ${b.method}` ? -1 : `${a.path} ${a.method}` > `${b.path} ${b.method}` ? 1 : 0);
}

export async function collectRuntimeRoutes(): Promise<RuntimeRoute[]> {
  if (process.env.NODE_ENV !== 'test') throw new Error('Runtime inventory must run with NODE_ENV=test (never starts the server)');
  // Never inherit production credentials. createApp catches its optional config read at this closed local port.
  const names = ['DATABASE_URL', 'POSTGRES_URL', 'SUPABASE_DB_URL'] as const;
  const previous = names.map(name => process.env[name]);
  for (const name of names) process.env[name] = 'postgresql://unconfigured@127.0.0.1:1/agent20_inventory_no_database';
  try { return await enumerateRoutes(async () => (await import('../../../server')).createApp()); }
  finally {
    names.forEach((name, i) => { if (previous[i] === undefined) delete process.env[name]; else process.env[name] = previous[i]; });
  }
}

// P-03-1: does resolveSafeTarget refuse loopback / metadata written as IPv6 literals?
import { resolveSafeTarget } from '../../../src/server/utils/safeFetch';
const noDns = async () => { throw new Error('dns not used'); };
const cases = [
  'http://[::ffff:127.0.0.1]/', 'http://[::ffff:169.254.169.254]/latest/meta-data/', 'http://[::ffff:10.0.0.1]/',
  'http://[::127.0.0.1]/', 'http://[64:ff9b::a9fe:a9fe]/', 'http://[2002:7f00:1::]/', 'http://127.1/', 'http://2130706433/', 'http://0x7f.1/',
];
for (const c of cases) {
  try { const t = await resolveSafeTarget(c, undefined, noDns as never); console.log('ALLOWED ', c, '->', t.url.hostname, t.address, t.family); }
  catch (e) { console.log('refused ', c, '|', (e as Error).message.slice(0, 70)); }
}

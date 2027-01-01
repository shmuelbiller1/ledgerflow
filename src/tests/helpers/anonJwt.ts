/** Shared anonymous JWT fixture for SEC-13 route matrix tests (with a live auth.users row when Postgres is active). */
import { TestSignIn } from './testSignIn';

export async function mintAnonJwt(uid: string, admin = false): Promise<string> {
  const configuredDbUrl = process.env.LF_TEST_DATABASE_URL || process.env.DATABASE_URL || '';
  if (configuredDbUrl.startsWith('postgres')) {
    try {
      const { getDb } = await import('../../server/db/firestore');
      const now = new Date().toISOString();
      const db = getDb();
      await db.pool.query(
        `insert into auth.users (id, email, email_confirmed_at, raw_app_meta_data) values ($1::uuid, $2, now(), '{}'::jsonb) on conflict (id) do update set email_confirmed_at = now()`,
        [uid, `${uid}@sec13.test`],
      );
      if (admin) {
        // #1335 C2: admin rights are verified against the directory, so the fixture writes the rows a
        // real administrator has (fixed uid, so repeated runs merge instead of accumulating).
        await db.collection('users').doc(uid).set({ uid, email: `${uid}@sec13.test`, role: 'admin', updatedAt: now }, { merge: true });
        await db.collection('admins').doc(uid).set({ uid, email: `${uid}@sec13.test`, isAdmin: true, updatedAt: now }, { merge: true });
      }
    } catch { /* no usable database: the claims fast path is the only path */ }
  }
  const nowSec = Math.floor(Date.now() / 1000);
  return new TestSignIn({
    is_anonymous: true,
    email_verified: true,
    aal: 'aal2',
    role: 'authenticated',
    auth_time: nowSec,
    amr: [{ method: 'password', timestamp: nowSec }],
    app_metadata: admin ? { admin: true, role: 'admin', provider: 'anonymous' } : { provider: 'anonymous' },
  })
    .setSubject(uid)
    .setAudience('authenticated')
    .setIssuer(`${process.env.SUPABASE_URL}/auth/v1`)
    .setIssuedAt()
    .setExpirationTime('1h')
    .sign();
}

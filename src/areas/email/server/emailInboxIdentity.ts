import type { Firestore } from '../../../server/db/firestore';
import type { KnownIdentityClaims } from '../domain/emailThreading';

/**
 * Who a workspace knows as its own, for the impostor check. Split from the service so the ingest file
 * stays readable; the rules themselves live in `domain/emailThreading.ts` (`claimsKnownIdentity`).
 */

/**
 * Who this workspace knows as its own, for the impostor check: the business's name, its people's
 * addresses (and names where a profile carries them), and its suppliers' names, addresses and contact
 * people. Best-effort by design — a missing list only loses the plain impostor warning, never the mail.
 */
export async function knownIdentityClaims(
  db: Firestore,
  workspaceId: string,
  workspace: { uid?: unknown; name?: unknown; members?: unknown } | undefined,
): Promise<KnownIdentityClaims> {
  const names: string[] = [];
  const addresses: string[] = [];
  const addName = (value: unknown) => { if (typeof value === 'string' && value.trim()) names.push(value.trim()); };
  const addAddress = (value: unknown) => { if (typeof value === 'string' && value.trim()) addresses.push(value.trim().toLowerCase()); };
  addName(workspace?.name);
  const memberIds = new Set<string>();
  if (typeof workspace?.uid === 'string' && workspace.uid) memberIds.add(workspace.uid);
  if (Array.isArray(workspace?.members)) {
    for (const member of workspace.members) if (typeof member === 'string' && member) memberIds.add(member);
  }
  for (const uid of [...memberIds].slice(0, 100)) {
    try {
      const person = (await db.collection('users').doc(uid).get()).data() as Record<string, unknown> | undefined;
      addAddress(person?.email);
      addName(person?.displayName);
      addName(person?.name);
    } catch { /* best-effort list */ }
  }
  try {
    const vendors = await db.collection('vendors').where('workspaceId', '==', workspaceId).limit(500).get();
    for (const doc of vendors.docs) {
      const vendor = doc.data() as Record<string, unknown>;
      addName(vendor.name);
      addAddress(vendor.email);
      if (Array.isArray(vendor.contacts)) {
        for (const contact of vendor.contacts.slice(0, 20)) {
          const person = contact as Record<string, unknown>;
          addAddress(person.email);
          addName(person.name);
        }
      }
    }
  } catch { /* best-effort list */ }
  return { names, addresses };
}

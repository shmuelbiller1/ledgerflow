/**
 * The Vault's list of files while uploads are in flight (src/components/forensics/Vault.tsx): `uploadKey` keeps one
 * card from showing to saved. When the save answers, the listed copy of the saved row (if the list refreshed first)
 * gives way to the card already shown.
 */
/**
 * A list refresh keeps what is on screen for uploads: a saved row keeps the key its card was shown under, and a
 * file still being saved (its temporary id is not in the list yet) stays at the top until the save answers.
 */
export function mergeUploads<T extends { id: string; uploadKey?: string }>(shown: readonly T[], listed: readonly T[]): T[] {
  const keys = new Map(shown.filter(d => d.uploadKey).map(d => [d.id, d.uploadKey!]));
  const listedIds = new Set(listed.map(d => d.id));
  const saving = shown.filter(d => d.uploadKey && d.uploadKey === d.id && !listedIds.has(d.id));
  return [...saving, ...listed.map(d => (keys.has(d.id) ? { ...d, uploadKey: keys.get(d.id) } : d))];
}

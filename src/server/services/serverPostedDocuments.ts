const SERVER_POSTED: Record<string, string> = { invoices: 'Invoices', bills: 'Bills', creditNotes: 'Credit notes', vendorCredits: 'Vendor credits' };
/**
 * What only the server writes on an entry's `metadata`: which document or credit it belongs to, and what it took of one.
 * Settlements read those entries to know what is still open and under which label, so a hand-made entry never carries them.
 */
const DOCUMENT_KEYS: Record<string, string> = {
  invoiceId: 'Invoices', paymentId: 'Payments', billId: 'Bills', creditNoteId: 'Credit notes', vendorCreditId: 'Vendor credits', refundOfCreditId: 'Credit refunds', clearedParts: 'Credit refunds',
};
const isSet = (value: unknown) => value != null && value !== '';

/** The kind of document an entry's metadata says it was posted for. */
const documentOf = (metadata: Record<string, unknown> | undefined): string | null => {
  const key = Object.keys(DOCUMENT_KEYS).find(k => isSet(metadata?.[k]));
  return key ? DOCUMENT_KEYS[key] : null;
};

/** The kind of document a bulk request saves or posts entries for, when the server must build them instead. */
export function documentPostedByServer(body: { entityMutation?: { collection?: unknown }; transactions?: unknown } | undefined): string | null {
  const collection = String(body?.entityMutation?.collection ?? '');
  if (Object.hasOwn(SERVER_POSTED, collection)) return SERVER_POSTED[collection];
  for (const tx of Array.isArray(body?.transactions) ? body!.transactions as Array<{ metadata?: Record<string, unknown> }> : []) {
    const document = documentOf(tx?.metadata);
    if (document) return document;
  }
  return null;
}

/**
 * The refusal for an edit that ties an entry to a document (whole `metadata`, or one `metadata.x` of a partial update):
 * its lines would count as that document's own. What the entry carries already stays as it is.
 */
export function documentLinkEditRefusal(stored: { metadata?: unknown }, next: Record<string, unknown>): string | null {
  const metadataOf = (value: unknown) => (value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {});
  const had = metadataOf(stored.metadata), sent = { ...metadataOf(next.metadata) };
  for (const [key, value] of Object.entries(next)) if (key.startsWith('metadata.')) sent[key.split('.')[1]] = value;
  const added = Object.fromEntries(Object.entries(sent).filter(([key, value]) => JSON.stringify(value) !== JSON.stringify(had[key])));
  const document = documentOf(added);
  return document ? `${document} are saved and posted by the server: an entry is not tied to one by editing it.` : null;
}

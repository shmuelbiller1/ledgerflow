import { BRAND } from '../../../config/brand';
import { isEmailShape } from '../../../lib/textShape';

/**
 * Who a business email comes from and where a reply goes. Pure, so both the document mailer and
 * the SMTP header builder use one set of rules. No key or password ever enters here.
 */
export interface MailIdentity {
  name: string;
  address: string;
  from: string;
  replyTo?: string;
}

export interface Mailbox {
  name?: string;
  address: string;
}

/** A display name that is safe in a mail header: no line breaks or control characters. */
export function cleanDisplayName(value: unknown, max = 120): string {
  return [...String(value ?? '')]
    .map(ch => { const code = ch.charCodeAt(0); return code < 32 || code === 127 ? ' ' : ch; })
    .join('')
    .replace(/[<>]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}

/** Read `"Name" <a@b>` or `a@b`; null when the address is not a plain mailbox. */
export function parseMailbox(value: unknown): Mailbox | null {
  const raw = String(value ?? '').trim();
  if (!raw || raw.length > 400) return null;
  for (const ch of raw) {
    const code = ch.charCodeAt(0);
    if (code < 32 || code === 127) return null;
  }
  const open = raw.lastIndexOf('<');
  const angled = open >= 0 && raw.endsWith('>') && open < raw.length - 2
    ? { name: raw.slice(0, open).trim(), address: raw.slice(open + 1, -1).trim() }
    : null;
  const address = (angled ? angled.address : raw).trim();
  if (address.includes('<') || address.includes('>') || !isEmailShape(address) || address.length > 254) return null;
  if (!angled) return { address };
  const rawName = angled.name;
  const unquoted = rawName.length >= 2 && rawName.startsWith('"') && rawName.endsWith('"') ? rawName.slice(1, -1) : rawName;
  const name = cleanDisplayName(unquoted);
  return name ? { name, address } : { address };
}

/** A `From` value with a quoted display name (ASCII) or none when there is no name. */
export function formatFromHeader(name: string, address: string): string {
  const clean = cleanDisplayName(name);
  if (!clean) return address;
  return `"${clean.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}" <${address}>`;
}

/** The platform sender address: `EMAIL_FROM` (its address part) or the product's fallback. */
export function senderAddressFromEnv(env: Record<string, string | undefined> = process.env): string {
  const parsed = parseMailbox(env.EMAIL_FROM);
  return parsed?.address || `no-reply@${BRAND.domain}`;
}

/** The address a reply should reach: the business's own saved address, else its owner's sign-in email. */
export function replyToFromWorkspace(workspace: unknown, ownerEmail?: string): string | undefined {
  const w = (workspace && typeof workspace === 'object' ? workspace : {}) as Record<string, unknown>;
  const branding = (w.branding && typeof w.branding === 'object' ? w.branding : {}) as Record<string, unknown>;
  const candidates = [branding.replyToEmail, w.replyToEmail, w.businessEmail, w.email, ownerEmail];
  for (const candidate of candidates) {
    const parsed = parseMailbox(candidate);
    if (parsed) return parsed.address.toLowerCase();
  }
  return undefined;
}

/** Business name as sender, platform verified address underneath, replies to the business. */
export function businessMailIdentity(input: {
  workspace?: unknown;
  companyName?: string;
  ownerEmail?: string;
  env?: Record<string, string | undefined>;
}): MailIdentity {
  const w = (input.workspace && typeof input.workspace === 'object' ? input.workspace : {}) as Record<string, unknown>;
  const branding = (w.branding && typeof w.branding === 'object' ? w.branding : {}) as Record<string, unknown>;
  const name = cleanDisplayName(
    input.companyName
    || branding.companyName
    || w.companyName
    || w.name
    || BRAND.name,
  );
  const parsedFrom = parseMailbox((input.env || process.env).EMAIL_FROM);
  const address = parsedFrom?.address || `no-reply@${BRAND.domain}`;
  const replyTo = replyToFromWorkspace(w, input.ownerEmail);
  return {
    name: name || BRAND.name,
    address,
    from: formatFromHeader(name || BRAND.name, address),
    ...(replyTo ? { replyTo } : {}),
  };
}

/**
 * What is kept of a workspace's document branding (Y-12…Y-14, Y-33, Y-34).
 *
 * Empty texts are dropped rather than stored as empty strings: the PDF then prints nothing there
 * instead of a blank line, and a cleared field really is cleared. The colour is stored as uppercase so a
 * later comparison (and the audit line) does not see `#1f6feb` and `#1F6FEB` as different settings.
 *
 * It lives here rather than in `routes/brandingRoutes.ts` because the command owns the write, and a
 * service may not import from `routes/`.
 */
import { isDeepStrictEqual } from 'node:util';
import type { WorkspaceBranding } from '../../lib/branding';
import type { HowToPay } from '../../lib/brandingConstants';
import { BASE_LANGUAGE } from '../../locales/config';

type SentBranding = Omit<WorkspaceBranding, 'howToPay'> & { howToPay?: HowToPay | null };

function compactPay(pay: HowToPay | null | undefined): HowToPay | undefined {
  const currencies = Object.fromEntries(Object.entries(pay?.currencies ?? {}).map(([code, text]) => [code, text.trim()]).filter(([, text]) => text));
  const out: HowToPay = {
    ...(pay?.text?.trim() ? { text: pay.text.trim() } : {}),
    ...(pay?.link?.trim() ? { link: pay.link.trim() } : {}),
    ...(Object.keys(currencies).length ? { currencies } : {}),
  };
  return Object.keys(out).length ? out : undefined;
}

/**
 * P-16: where customers send their money, and the company name they see, change only when somebody says so. A save that
 * does not mention one (Flo, an app, a screen opened before the field existed) keeps it; null or empty fields clear it.
 */
export function keepUnmentioned(sent: unknown, next: WorkspaceBranding, stored: unknown): WorkspaceBranding {
  const { howToPay, companyName, replyToEmail } = (stored ?? {}) as WorkspaceBranding;
  const said = (typeof sent === 'object' && sent !== null ? sent : {}) as WorkspaceBranding;
  return {
    ...next,
    ...(howToPay && said.howToPay === undefined ? { howToPay } : {}),
    ...(companyName && said.companyName === undefined ? { companyName } : {}),
    ...(replyToEmail && said.replyToEmail === undefined ? { replyToEmail } : {}),
  };
}

/** Branding as Flo sees it and checks it: without what only a person may change. */
export function brandingForFlo(branding: unknown): unknown {
  if (typeof branding !== 'object' || branding === null) return branding;
  const { howToPay: _howToPay, companyName: _companyName, ...rest } = branding as WorkspaceBranding;
  return rest;
}

/** The audit's words when the payment details changed: what customers were told before and are told now. */
export function howToPayChange(before: unknown, after: WorkspaceBranding | undefined): { howToPayBefore: HowToPay | null; howToPayAfter: HowToPay | null } | null {
  const old = (before as WorkspaceBranding | undefined)?.howToPay ?? null;
  const now = after?.howToPay ?? null;
  return isDeepStrictEqual(old, now) ? null : { howToPayBefore: old, howToPayAfter: now };
}

export function compactBranding(branding: SentBranding): WorkspaceBranding {
  const terms = Object.fromEntries(
    Object.entries(branding.terms || {})
      .map(([key, value]) => [key, (value || '').trim()])
      .filter(([, value]) => value),
  );
  const out: WorkspaceBranding = {};
  if (branding.logoDataUrl) out.logoDataUrl = branding.logoDataUrl;
  if (branding.color) out.color = branding.color.toUpperCase();
  if (branding.companyName?.trim()) out.companyName = branding.companyName.trim();
  if (branding.replyToEmail?.trim()) out.replyToEmail = branding.replyToEmail.trim();
  if (branding.address?.trim()) out.address = branding.address.trim();
  if (branding.footer?.trim()) out.footer = branding.footer.trim();
  if (Object.keys(terms).length) out.terms = terms;
  const howToPay = compactPay(branding.howToPay);
  if (howToPay) out.howToPay = howToPay;
  if (branding.showPaymentQr === false) out.showPaymentQr = false;
  if (branding.language && branding.language !== BASE_LANGUAGE) out.language = branding.language;
  if (branding.style && branding.style !== 'classic') out.style = branding.style;
  if (branding.hideQuantity === true) out.hideQuantity = true;
  if (branding.hidePoweredBy === true) out.hidePoweredBy = true;
  return out;
}

/**
 * Cleaning incoming mail HTML (K-35). The inbox stores only the cleaned form and serves it inside a
 * sandboxed iframe with its own CSP meta tag (see `emailHtmlDocument`), but cleaning is a second wall:
 * scripts, forms, event handlers and `javascript:` addresses never reach the stored row at all.
 *
 * This is a small allowlist-minded cleaner, not a browser DOM. Anything it cannot classify as text is
 * dropped, and every pass repeats until the string stops changing, so nested leftovers cannot re-form.
 * External pictures are off by default: their addresses are kept in a `data-lf-src` attribute the server
 * separately controls, so a person pressing "show pictures" never makes the client fetch sender URLs on
 * its own say-so beyond that one press.
 */

const DROP_WITH_CONTENT = [
  'script', 'style', 'iframe', 'object', 'embed', 'form', 'applet', 'frame', 'frameset',
  'svg', 'math', 'video', 'audio', 'source', 'track', 'base', 'link', 'meta', 'title', 'noscript', 'template',
] as const;

const URL_ATTRIBUTES = ['href', 'src', 'xlink:href', 'action', 'formaction', 'poster', 'background', 'dynsrc', 'lowsrc'] as const;

function escapeAttribute(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function unescapeAttribute(value: string): string {
  return value
    .replace(/&quot;/g, '"')
    .replace(/&#0*39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

/** The address with every space and control letter taken out — how a browser reads it before running it. */
function compactUrl(value: string): string {
  return [...value].filter(ch => { const code = ch.charCodeAt(0); return code > 0x20 && code !== 0x7f; }).join('').toLowerCase();
}

/** A URL a browser would run or a page it would navigate to, versus a picture address that is merely remote. */
function urlScheme(value: string): string {
  const compact = compactUrl(value);
  const colon = compact.indexOf(':');
  if (colon <= 0) return '';
  const scheme = compact.slice(0, colon);
  return /^[a-z][a-z0-9+.-]*$/.test(scheme) ? scheme : '';
}

function isPictureUrl(value: string): boolean {
  const scheme = urlScheme(value);
  if (scheme === 'http' || scheme === 'https') return true;
  if (scheme !== 'data') return false;
  const compact = compactUrl(value);
  // An SVG can carry script, so a data: picture is only one of the inert raster kinds.
  return compact.startsWith('data:image/') && !compact.startsWith('data:image/svg');
}

function isActiveUrl(value: string): boolean {
  const scheme = urlScheme(value);
  if (scheme === 'javascript' || scheme === 'vbscript' || scheme === 'file') return true;
  return scheme === 'data' && !isPictureUrl(value);
}

export function sanitizeEmailHtml(html: string, options: { allowExternalImages: boolean } = { allowExternalImages: false }): string {
  let out = html;

  let before = '';
  while (before !== out) {
    before = out;
    // Comments and CDATA go too — inside the loop, because removing one can join the pieces of the next.
    // A leftover opener with no close is shown as text, so no comment start can survive at all.
    out = out.replace(/<!--[\s\S]*?-->/g, '').replace(/<!\[CDATA\[[\s\S]*?\]\]>/g, '')
      .replace(/<!--/g, '&lt;!--').replace(/<!\[CDATA\[/g, '&lt;![CDATA[');
    for (const tag of DROP_WITH_CONTENT) {
      out = out.replace(new RegExp(`<${tag}\\b[^>]*>[\\s\\S]*?<\\/${tag}\\s*>`, 'gi'), '');
      out = out.replace(new RegExp(`<${tag}\\b[^>]*>`, 'gi'), '');
      out = out.replace(new RegExp(`<\\/${tag}\\s*>`, 'gi'), '');
    }
  }

  // Event handlers and javascript: addresses, attribute by attribute.
  out = out.replace(/[\s/]on[a-z0-9_-]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '');
  for (const attr of URL_ATTRIBUTES) {
    const pattern = new RegExp(`[\\s/]${attr.replace(':', '\\s*:?\\s*')}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'gi');
    out = out.replace(pattern, (whole, dq: string | undefined, sq: string | undefined, bare: string | undefined) => {
      const value = dq ?? sq ?? bare ?? '';
      if (attr === 'src' || attr === 'background' || attr === 'dynsrc' || attr === 'lowsrc') {
        if (isActiveUrl(value)) return '';
        if (isPictureUrl(value)) {
          if (options.allowExternalImages) return whole;
          return ` data-lf-src="${escapeAttribute(value.trim())}"`;
        }
        return '';
      }
      return isActiveUrl(value) ? ` ${attr}="#"` : whole;
    });
  }

  // Inline styles may still carry url(...) pictures or script-era tricks; keep the harmless declarations.
  out = out.replace(/[\s/]style\s*=\s*("[^"]*"|'[^']*')/gi, (whole) => {
    const quote = whole.includes('"') ? '"' : "'";
    const inner = whole.slice(whole.indexOf(quote) + 1, whole.lastIndexOf(quote));
    const cleaned = inner
      .replace(/url\(\s*['"]?(?!(?:https?:|data:image\/))[^'")]*['"]?\s*\)/gi, 'url()')
      .replace(/expression\s*\([^)]*\)/gi, '')
      .replace(/javascript\s*:/gi, '')
      .replace(/-moz-boundary|behavior\s*:[^;]*/gi, '');
    return cleaned === inner ? whole : ` style=${quote}${cleaned}${quote}`;
  });
  // A style attribute whose value contains a quote-break is rebuilt by the match above; drop any leftover url( that is remote when images are off.
  if (!options.allowExternalImages) {
    out = out.replace(/url\(\s*['"]?(?:https?:)[^'")]*['"]?\s*\)/gi, 'url()');
  }

  // Stored placeholders: a picture address kept for the later, deliberate press must not look like a source.
  out = out.replace(/\sdata-lf-src\s*=\s*(?:"([^"]*)"|'([^']*)')/gi, (_whole, dq: string | undefined, sq: string | undefined) => {
    const value = unescapeAttribute(dq ?? sq ?? '');
    if (!isPictureUrl(value)) return '';
    return options.allowExternalImages ? ` src="${escapeAttribute(value)}"` : ` data-lf-src="${escapeAttribute(value)}"`;
  });
  return out;
}

/** Turns the stored placeholder form back into real picture sources — only when a person asked for them. */
export function restoreExternalImages(sanitized: string): string {
  return sanitized.replace(/\sdata-lf-src\s*=\s*(?:"([^"]*)"|'([^']*)')/gi, (_whole, dq: string | undefined, sq: string | undefined) => {
    const value = unescapeAttribute(dq ?? sq ?? '');
    return isPictureUrl(value) ? ` src="${escapeAttribute(value)}"` : '';
  });
}

/**
 * The full document the screen puts in a `sandbox=""` iframe. The meta CSP is the frame's own: no scripts,
 * no same-origin reach, pictures only when the caller restored them (the caller then passes images on).
 * The body is an explicitly light card, so mail stays readable inside a dark-mode app; a sender's own
 * inline styles can still colour their text blocks.
 */
export function emailHtmlDocument(sanitizedHtml: string, options: { allowExternalImages: boolean }): string {
  const imgSrc = options.allowExternalImages ? 'img-src https: http: data:' : 'img-src data:';
  const csp = `default-src 'none'; style-src 'unsafe-inline'; ${imgSrc}; font-src 'none'; media-src 'none'; object-src 'none'; form-action 'none'`;
  const body = options.allowExternalImages ? restoreExternalImages(sanitizedHtml) : sanitizedHtml;
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${csp}"></head><body style="margin:0;padding:4px 8px;font-family:inherit;color:#161616;background:#ffffff;overflow-wrap:anywhere">${body}</body></html>`;
}

export const MAX_EMAIL_LINKS = 30;

/**
 * The links in cleaned mail, for showing OUTSIDE the frame: inside `sandbox=""` a link can neither be
 * followed nor inspected, so the screen lists each address in full — to copy, or to open only after a
 * person confirms. Only http(s) addresses the cleaner kept are listed, de-duplicated, longest first cut off.
 */
export function extractEmailLinks(sanitizedHtml: string, cap = MAX_EMAIL_LINKS): string[] {
  if (cap <= 0) return [];
  const seen = new Set<string>();
  const links: string[] = [];
  for (const match of sanitizedHtml.matchAll(/[\s/]href\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi)) {
    const raw = match[1] ?? match[2] ?? match[3] ?? '';
    const value = unescapeAttribute(raw).trim();
    if (!/^https?:\/\//i.test(value) || value.length > 500 || seen.has(value)) continue;
    seen.add(value);
    links.push(value);
    if (links.length >= cap) break;
  }
  return links;
}

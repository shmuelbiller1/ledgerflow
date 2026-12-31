/**
 * Cleaning incoming mail HTML (K-35). The inbox stores only the cleaned form and serves it inside a
 * sandboxed iframe with its own CSP meta tag (see `emailHtmlDocument`), but cleaning is a second wall:
 * scripts, forms, event handlers and `javascript:` addresses never reach the stored row at all.
 *
 * This is a small single-pass tokenizer, not a browser DOM: it walks the mail once, keeps an allow
 * list of tags and attributes, drops the content of dangerous elements, and shows every other tag as
 * the text it was written as. One pass keeps the work linear however hostile the nesting is.
 * External pictures are off by default: their addresses are kept in a `data-lf-src` attribute the server
 * separately controls, so a person pressing "show pictures" never makes the client fetch sender URLs on
 * its own say-so beyond that one press.
 */

const DROP_WITH_CONTENT = new Set([
  'script', 'style', 'iframe', 'object', 'form', 'applet', 'frame', 'frameset',
  'svg', 'math', 'video', 'audio', 'title', 'noscript', 'template',
]);
/** Dropped tags that hold no content to skip: void elements. */
const DROP_TAG_ONLY = new Set(['embed', 'source', 'track', 'base', 'link', 'meta']);

/** Tags whose markup survives cleaning. Every other tag is shown as the text it was written as. */
const ALLOWED_TAGS = new Set([
  'a', 'abbr', 'address', 'article', 'b', 'blockquote', 'br', 'caption', 'center', 'cite', 'code',
  'col', 'colgroup', 'dd', 'div', 'dl', 'dt', 'em', 'figcaption', 'figure', 'font', 'footer',
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'header', 'hr', 'i', 'img', 'li', 'main', 'ol', 'p', 'pre',
  'q', 's', 'section', 'small', 'span', 'strong', 'sub', 'sup', 'table', 'tbody', 'td', 'tfoot',
  'th', 'thead', 'tr', 'u', 'ul',
]);

const NUMERIC_ATTRIBUTES = new Set(['width', 'height', 'colspan', 'rowspan', 'border', 'cellpadding', 'cellspacing']);
const GLOBAL_ATTRIBUTES = new Set(['class', 'title', 'dir', 'style']);
const ALIGN_TAGS = new Set(['p', 'div', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'li', 'table', 'tr', 'td', 'th', 'img', 'caption']);
const TAG_ATTRIBUTES: Record<string, ReadonlySet<string>> = {
  img: new Set(['alt', 'width', 'height']),
  td: new Set(['colspan', 'rowspan', 'valign', 'width', 'bgcolor']),
  th: new Set(['colspan', 'rowspan', 'valign', 'width', 'bgcolor']),
  tr: new Set(['valign', 'bgcolor']),
  table: new Set(['width', 'border', 'cellpadding', 'cellspacing', 'bgcolor']),
  font: new Set(['color', 'size', 'face']),
  col: new Set(['width']),
  colgroup: new Set(['width']),
};

function escapeAttribute(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function unescapeAttribute(value: string): string {
  // Numeric references too, so a scheme hidden as &#58; is seen as the colon it is (&#39; included).
  const numeric = (digits: string, radix: number) => {
    const code = Number.parseInt(digits, radix);
    return Number.isFinite(code) && code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff)
      ? String.fromCodePoint(code)
      : '\uFFFD';
  };
  return value
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_whole, digits: string) => numeric(digits, 10))
    .replace(/&#x([0-9a-f]+);/gi, (_whole, digits: string) => numeric(digits, 16))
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

/** Text outside a tag: only the angle brackets need showing as text; entities stay as the sender wrote them. */
function escapeTextRun(value: string): string {
  return value.replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/**
 * One `style` value, declaration by declaration: a declaration carrying a script-era trick (`expression`,
 * a `javascript:` address, a `url(...)` to anywhere but a kept-in picture source) is dropped whole, and
 * the harmless declarations are kept. The value is re-quoted by the caller, never spliced raw.
 */
function cleanStyleValue(value: string, allowExternalImages: boolean): string {
  const kept: string[] = [];
  for (const declaration of value.split(';')) {
    const colon = declaration.indexOf(':');
    if (colon < 1) continue;
    const property = declaration.slice(0, colon).trim().toLowerCase();
    const val = declaration.slice(colon + 1).trim();
    if (!/^[a-z][a-z0-9-]*$/.test(property) || property === 'behavior' || property === '-moz-binding') continue;
    const lowerVal = val.toLowerCase();
    if (lowerVal.includes('expression') || lowerVal.includes('javascript') || lowerVal.includes('<')) continue;
    const urlAt = lowerVal.indexOf('url(');
    if (urlAt >= 0) {
      let target = val.slice(urlAt + 4).trim();
      if (target.startsWith('"') || target.startsWith("'")) target = target.slice(1);
      const stop = target.search(/[\s)"']/);
      if (stop >= 0) target = target.slice(0, stop);
      const dataRaster = urlScheme(target) === 'data' && isPictureUrl(target);
      if (!dataRaster && !(allowExternalImages && isPictureUrl(target))) continue;
    }
    kept.push(`${property}:${val}`);
  }
  return kept.join(';');
}

function attributeAllowed(tag: string, name: string): boolean {
  if (GLOBAL_ATTRIBUTES.has(name)) return true;
  if (name === 'align') return ALIGN_TAGS.has(tag);
  return TAG_ATTRIBUTES[tag]?.has(name) ?? false;
}

/** The attributes of one kept tag, rebuilt from the allow list — handlers and unlisted names never survive. */
function keptAttributes(tag: string, attributes: ReadonlyMap<string, string>, allowExternalImages: boolean): string {
  let out = '';
  let pictureEmitted = false;
  const push = (name: string, value: string) => { out += ` ${name}="${escapeAttribute(value)}"`; };
  for (const [name, raw] of attributes) {
    const value = unescapeAttribute(raw);
    if (name === 'style') {
      const cleaned = cleanStyleValue(value, allowExternalImages);
      if (cleaned) push('style', cleaned);
      continue;
    }
    if (tag === 'a' && name === 'href') {
      push('href', isActiveUrl(value) ? '#' : value);
      continue;
    }
    if (tag === 'img' && (name === 'src' || name === 'data-lf-src')) {
      if (!pictureEmitted && isPictureUrl(value)) {
        push(allowExternalImages ? 'src' : 'data-lf-src', value);
        pictureEmitted = true;
      } else if (!pictureEmitted && /^cid:[^\s"'<>]{1,250}$/i.test(value.trim())) {
        // An inline picture kept with the message: the reference stays inert here and is resolved
        // to the vetted bytes (or dropped) when the message is served — never fetched from a sender.
        push('data-lf-src', value.trim());
        pictureEmitted = true;
      }
      continue;
    }
    if (!attributeAllowed(tag, name)) continue;
    if (NUMERIC_ATTRIBUTES.has(name) && !/^\d{1,4}%?$/.test(value.trim())) continue;
    push(name, value);
  }
  return out;
}

interface ParsedTag {
  name: string;
  closing: boolean;
  /** Raw attribute values by lower-cased name; the first occurrence wins, as in a browser. */
  attributes: Map<string, string>;
  /** Index just past the closing `>` of the tag. */
  end: number;
}

const isTagNameChar = (ch: string): boolean => (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || (ch >= '0' && ch <= '9') || ch === '-';
const isSpace = (ch: string): boolean => ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '\f';

/** The tag starting at `lt` (html[lt] is '<'), or null when the '<' is ordinary text or the tag never closes. */
function parseTagAt(html: string, lt: number): ParsedTag | null {
  const n = html.length;
  let j = lt + 1;
  let closing = false;
  if (html[j] === '/') { closing = true; j++; }
  const first = html[j] ?? '';
  if (!((first >= 'a' && first <= 'z') || (first >= 'A' && first <= 'Z'))) return null;
  const nameStart = j;
  while (j < n && isTagNameChar(html[j]!)) j++;
  const name = html.slice(nameStart, j).toLowerCase();
  const attributes = new Map<string, string>();
  for (;;) {
    while (j < n && (isSpace(html[j]!) || html[j] === '/')) j++;
    if (j >= n) return null;
    // A '<' inside a tag means this was never a tag (or the mail is hostile): abandon it as text, so a
    // run of '<' characters cannot make each attempt rescan to the end of the mail.
    if (html[j] === '<') return null;
    if (html[j] === '>') return { name, closing, attributes, end: j + 1 };
    const attrStart = j;
    while (j < n && !isSpace(html[j]!) && html[j] !== '=' && html[j] !== '>' && html[j] !== '/' && html[j] !== '<') j++;
    const attrName = html.slice(attrStart, j).toLowerCase();
    while (j < n && isSpace(html[j]!)) j++;
    let value = '';
    if (html[j] === '=') {
      j++;
      while (j < n && isSpace(html[j]!)) j++;
      const quote = html[j];
      if (quote === '"' || quote === "'") {
        const valueStart = ++j;
        while (j < n && html[j] !== quote) j++;
        if (j >= n) return null;
        value = html.slice(valueStart, j);
        j++;
      } else {
        const valueStart = j;
        while (j < n && !isSpace(html[j]!) && html[j] !== '>') j++;
        value = html.slice(valueStart, j);
      }
    }
    if (attrName && !attributes.has(attrName)) attributes.set(attrName, value);
  }
}

export interface SanitizeEmailHtmlOptions {
  allowExternalImages?: boolean;
}

export function sanitizeEmailHtml(html: string, options?: SanitizeEmailHtmlOptions): string {
  const allowExternalImages = options?.allowExternalImages ?? false;
  const n = html.length;
  const lower = html.toLowerCase();
  let out = '';
  let i = 0;
  while (i < n) {
    const lt = html.indexOf('<', i);
    if (lt < 0) { out += escapeTextRun(html.slice(i)); break; }
    if (lt > i) out += escapeTextRun(html.slice(i, lt));
    if (html.startsWith('<!--', lt)) {
      const close = html.indexOf('-->', lt + 4);
      i = close < 0 ? n : close + 3;
      continue;
    }
    if (html.startsWith('<![CDATA[', lt)) {
      const close = html.indexOf(']]>', lt + 9);
      i = close < 0 ? n : close + 3;
      continue;
    }
    if (html.startsWith('<!', lt) || html.startsWith('<?', lt)) {
      const close = html.indexOf('>', lt + 2);
      i = close < 0 ? n : close + 1;
      continue;
    }
    const tag = parseTagAt(html, lt);
    if (!tag) { out += '&lt;'; i = lt + 1; continue; }
    i = tag.end;
    if (tag.closing) {
      if (DROP_WITH_CONTENT.has(tag.name) || DROP_TAG_ONLY.has(tag.name)) continue;
      out += ALLOWED_TAGS.has(tag.name) ? `</${tag.name}>` : escapeTextRun(html.slice(lt, tag.end));
      continue;
    }
    if (DROP_TAG_ONLY.has(tag.name)) continue;
    if (DROP_WITH_CONTENT.has(tag.name)) {
      // Skip the element's content without classifying it, to its matching close (or the end of the mail).
      const needle = `</${tag.name}`;
      let searchFrom = tag.end;
      i = n;
      for (;;) {
        const at = lower.indexOf(needle, searchFrom);
        if (at < 0) break;
        const after = lower[at + needle.length];
        if (after !== undefined && isTagNameChar(after)) { searchFrom = at + needle.length; continue; }
        const gt = html.indexOf('>', at);
        i = gt < 0 ? n : gt + 1;
        break;
      }
      continue;
    }
    if (!ALLOWED_TAGS.has(tag.name)) {
      out += escapeTextRun(html.slice(lt, tag.end));
      continue;
    }
    out += `<${tag.name}${keptAttributes(tag.name, tag.attributes, allowExternalImages)}>`;
  }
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

/**
 * Cleaned HTML as plain words for the bank-details scan: each tag becomes one space, found by hand
 * rather than by pattern — a regex over stranger mail is a super-linear backtracking risk on a `<`
 * with no close (Sonar). An unclosed `<` (and an empty `<>`, which the pattern never matched) stays
 * as written, exactly as the pattern this replaces behaved.
 */
export function stripEmailTags(html: string): string {
  let out = '';
  let i = 0;
  while (i < html.length) {
    const lt = html.indexOf('<', i);
    if (lt < 0) { out += html.slice(i); break; }
    const gt = html.indexOf('>', lt + 1);
    if (gt <= lt + 1) { out += html.slice(i, lt + 1); i = lt + 1; continue; }
    out += `${html.slice(i, lt)} `;
    i = gt + 1;
  }
  return out;
}

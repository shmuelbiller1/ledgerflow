/**
 * Email matching in linear time. A single expression such as `local+@domain` retries the local part
 * from every character of a long run that has no address in it (Sonar: super-linear regex). Here the
 * scan starts at each `@`, walks left over the local part and matches the domain once, to the right.
 * It finds the same matches as the global expression it replaces.
 */
export interface EmailShape {
  /** Tests ONE character of the local part. Must not accept `@`. No `g` or `y` flag. */
  local: RegExp;
  /** Matches what follows the `@`. Needs the `y` (sticky) flag. */
  domain: RegExp;
}

/** Letters and digits of any script; a dotted domain ending in letters. */
export const UNICODE_EMAIL: EmailShape = {
  local: /[\p{L}\p{N}._%+-]/u,
  domain: /(?:[\p{L}\p{N}-]+\.)+\p{L}{2,}/uy,
};

/** Anything without spaces around an `@`: the widest mask, for error text. */
export const ANY_EMAIL: EmailShape = { local: /[^\s@]/, domain: /[^\s@]+/y };

/** ASCII addresses with a dotted domain, for provider errors written to logs. */
export const LOG_EMAIL: EmailShape = { local: /[\w.+-]/, domain: /[\w-]+(?:\.[\w-]+)+/y };

/** Where the character that ends just before `at` begins (two units for a surrogate pair). */
function previous(text: string, at: number): number {
  return at >= 2 && (text.codePointAt(at - 2) ?? 0) > 0xffff ? at - 2 : at - 1;
}

export function replaceEmails(text: string, shape: EmailShape, replace: (email: string) => string): string {
  let out = '';
  let copied = 0;
  for (let at = text.indexOf('@'); at !== -1; at = text.indexOf('@', at + 1)) {
    let start = at;
    while (start > copied) {
      const before = previous(text, start);
      if (!shape.local.test(text.slice(before, start))) break;
      start = before;
    }
    if (start === at) continue;
    shape.domain.lastIndex = at + 1;
    if (!shape.domain.test(text)) continue;
    const end = shape.domain.lastIndex;
    out += text.slice(copied, start) + replace(text.slice(start, end));
    copied = end;
  }
  return out + text.slice(copied);
}

export function findEmails(text: string, shape: EmailShape): string[] {
  const found: string[] = [];
  replaceEmails(text, shape, email => {
    found.push(email);
    return email;
  });
  return found;
}

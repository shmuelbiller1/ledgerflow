/** Keeps only the digits of an authenticator code, so a pasted "123 456" or "123-456" works. */
export function totpDigits(code: string): string {
  return code.replace(/\D/g, '').slice(0, 6);
}

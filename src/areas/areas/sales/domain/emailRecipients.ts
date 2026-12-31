/** CC-01: the people one invoice is emailed to, from what was typed: separated by commas, semicolons or new lines, each once. */
/** The first thing typed there that is no address, so that nobody is left out unseen. */
export const notAnAddress = (typed: string): string | undefined => typed.split(/[,;\n]/).map(part => part.trim()).find(part => part && !/^\S+@\S+$/.test(part));

export const MOST_ADDRESSES = 10;

export function addressesOf(typed: string): string[] {
  const seen = new Map<string, string>();
  for (const part of typed.split(/[,;\n]/)) {
    const address = part.trim();
    if (address.includes('@') && !seen.has(address.toLowerCase())) seen.set(address.toLowerCase(), address);
  }
  return [...seen.values()];
}

export interface SentToEach { sent: string[]; failed: Array<{ address: string; reason: string }> }

/** One email for each person, one after the other: one that cannot be sent does not stop the rest. */
export async function sendToEach(addresses: string[], send: (address: string) => Promise<string>): Promise<SentToEach> {
  const result: SentToEach = { sent: [], failed: [] };
  for (const address of addresses) {
    try {
      result.sent.push(await send(address));
    } catch (err) {
      result.failed.push({ address, reason: err instanceof Error ? err.message : '' });
    }
  }
  return result;
}

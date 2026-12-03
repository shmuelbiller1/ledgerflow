/**
 * FLO-5: the archive import goes as one JSON request, and the server takes at most 50 MB for it. The whole
 * request (the chosen workspace, every template and the envelope) is measured in UTF-8 bytes before sending,
 * so a request the server would refuse is never offered (CodeRabbit #1072).
 */
export const IMPORT_REQUEST_LIMIT_BYTES = 50 * 1024 * 1024 - 64 * 1024;

export function importRequestBytes(body: unknown): number {
  return new TextEncoder().encode(JSON.stringify(body)).length;
}

export function importRequestFits(body: unknown, limit = IMPORT_REQUEST_LIMIT_BYTES): boolean {
  return importRequestBytes(body) <= limit;
}

/** The next free number a conflict refusal offers, so the form can be saved again with one click. */
export function nextFreeInvoiceNumberFromRefusal(err: unknown): string | undefined {
  const recordOf = (value: unknown) => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
  const record = recordOf(err);
  const details = recordOf(record?.details);
  const body = recordOf(record?.body);
  const bodyDetails = recordOf(body?.details);
  const bodyInnerDetails = recordOf(bodyDetails?.details);
  const nestedError = recordOf(record?.error);
  const nestedErrorBody = recordOf(nestedError?.body);
  const nestedErrorDetails = recordOf(nestedError?.details);
  for (const candidate of [record?.nextNumber, details?.nextNumber, body?.nextNumber, bodyDetails?.nextNumber, bodyInnerDetails?.nextNumber, nestedError?.nextNumber, nestedErrorBody?.nextNumber, nestedErrorDetails?.nextNumber]) {
    if (typeof candidate === 'string' && candidate.trim()) return candidate.trim();
  }
  const message = typeof record?.message === 'string' ? record.message : err instanceof Error ? err.message : '';
  const match = /next free (?:invoice )?number(?:,| is)?\s*([^\s.;,]+)/i.exec(message);
  return match?.[1];
}

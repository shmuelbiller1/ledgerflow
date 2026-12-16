/** Allowed quote/order stage transitions independent of request and persistence details. */
export function estimateStatusTransitionProblem(current: string, requested: string): string | null {
  if (current === 'accepted' && requested !== 'converted') {
    return 'An accepted order cannot be declined or accepted again; convert it to an invoice instead.';
  }
  if (current === 'declined' || current === 'expired') {
    return 'A declined or expired quote is closed; issue a new quote to continue.';
  }
  return null;
}

import { Transaction } from '../../types';
import Decimal from 'decimal.js';
import { validateSplitAllocations } from '../../lib/dimensionUtils';

/** A validation refusal, distinct from a database or configuration failure during preflight. */
export class PostingInputError extends Error {
  /** SEC-0c (#827, #821 follow-up): a refused posting is a 4xx the caller can act on — the command
   * runner reads these fields for its answer, so no door leaks a PostingInputError as a masked 500
   * any more (the bulk door mapped it by hand; every other door inherits this). The status follows
   * the reason: a closed period is the AUP-25 409, bad input is a 400. */
  readonly status: number;
  readonly code: 'INVALID_INPUT' | 'PERIOD_LOCKED';
  constructor(message: string, readonly reason: 'INVALID_INPUT' | 'PERIOD_LOCKED' = 'INVALID_INPUT', statusOverride?: number) {
    super(message);
    this.name = 'PostingInputError';
    this.code = reason;
    this.status = statusOverride ?? (reason === 'PERIOD_LOCKED' ? 409 : 400);
  }
}

export class DoubleEntryValidator {
  /**
   * Validates that a journal entry (transaction) balances safely and securely.
   * Sum(Debits) = Sum(Credits) and validates split allocation weight integrity (100%).
   */
  
  static validateJournalEntry(transaction: Transaction): boolean {
    if (!transaction || typeof transaction !== 'object') {
      throw new PostingInputError('Validation Failed: Invalid transaction payload.');
    }
    if (!Array.isArray(transaction.lines) || transaction.lines.length < 2) {
      throw new PostingInputError('Validation Failed: Transaction must have at least two line items (Double-entry requirement).');
    }
    
    // ISO 4217 Currency Code Validation
    if (transaction.currency && !/^[A-Z]{3}$/.test(transaction.currency)) {
      throw new PostingInputError('Validation Failed: Currency must be a valid ISO 4217 3-letter code (e.g., USD, EUR).');
    }

    // Validate line split allocation integrity if splits are defined
    for (let i = 0; i < transaction.lines.length; i++) {
      const line = transaction.lines[i];
      if (!line || typeof line !== 'object') {
        throw new PostingInputError(`Validation Failed: Invalid line object at index ${i}.`);
      }
      
      const amountCents = line.amountCents;
      if (typeof amountCents !== 'number' || !Number.isFinite(amountCents) || !Number.isSafeInteger(amountCents)) {
        throw new PostingInputError(`Validation Failed: Line ${i + 1} amount must be a valid finite integer in cents.`);
      }
      
      if (line.splitAllocations) {
        if (!Array.isArray(line.splitAllocations)) {
          throw new PostingInputError(`Validation Failed: Line ${i + 1} splitAllocations must be an array.`);
        }
        if (line.splitAllocations.length > 0) {
          const check = validateSplitAllocations(line.splitAllocations);
          if (!check.valid) {
            throw new PostingInputError(`Validation Failed: Line ${i + 1} split allocations invalid. ${check.error}`);
          }
        }
      }
    }
    
    const netImpact = transaction.lines.reduce((sum, line) => {
      const cents = Math.round(line.amountCents || 0);
      return sum.plus(new Decimal(cents));
    }, new Decimal(0));
    
    // Enforce strict zero-balance double-entry ledger equality
    if (!netImpact.isZero()) {
      const debitTotal = transaction.lines
        .filter(l => (l.amountCents || 0) > 0)
        .reduce((sum, l) => sum.plus(new Decimal(Math.round(l.amountCents || 0))), new Decimal(0));
      const creditTotal = transaction.lines
        .filter(l => (l.amountCents || 0) < 0)
        .reduce((sum, l) => sum.plus(new Decimal(Math.round(l.amountCents || 0))), new Decimal(0));
      throw new PostingInputError(`Validation Failed: Unbalanced entry. Net impact is ${netImpact.toString()} cents (Debits: ${debitTotal.toString()}, Credits: ${creditTotal.toString()}). Debits must exactly equal Credits.`);
    }
    
    return true;
  }

}


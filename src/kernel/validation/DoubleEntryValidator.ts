import { Transaction } from '../../types';
import Decimal from 'decimal.js';
import { validateSplitAllocations } from '../../lib/dimensionUtils';

export class PostingInputError extends Error {
  readonly status: number;
  readonly code: 'INVALID_INPUT' | 'PERIOD_LOCKED';
  constructor(message: string, readonly reason: 'INVALID_INPUT' | 'PERIOD_LOCKED' = 'INVALID_INPUT') {
    super(message);
    this.name = 'PostingInputError';
    this.code = reason;
    this.status = reason === 'PERIOD_LOCKED' ? 409 : 400;
  }
}

export class DoubleEntryValidator {
  
  static validateJournalEntry(transaction: Transaction): boolean {
    if (!transaction || typeof transaction !== 'object') {
      throw new PostingInputError('Validation Failed: Invalid transaction payload.');
    }
    if (!Array.isArray(transaction.lines) || transaction.lines.length < 2) {
      throw new PostingInputError('Validation Failed: Transaction must have at least two line items (Double-entry requirement).');
    }
    
    if (transaction.currency && !/^[A-Z]{3}$/.test(transaction.currency)) {
      throw new PostingInputError('Validation Failed: Currency must be a valid ISO 4217 3-letter code (e.g., USD, EUR).');
    }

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


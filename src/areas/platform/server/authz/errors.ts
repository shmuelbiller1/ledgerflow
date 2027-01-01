import type { RefuseDecision, RefusalCode, RefusalStatus } from '../../domain/authz/types';

/** The refusal thrown by requireAction and recheckInTransaction. It carries the one Decision. */
export class AuthzRefusal extends Error {
  readonly code: RefusalCode;
  readonly status: RefusalStatus;
  readonly action: string;
  readonly decision: RefuseDecision;

  constructor(decision: RefuseDecision) {
    super(decision.reason);
    this.name = 'AuthzRefusal';
    this.code = decision.code;
    this.status = decision.status;
    this.action = decision.action;
    this.decision = decision;
  }
}

export function isAuthzRefusal(error: unknown): error is AuthzRefusal {
  return error instanceof AuthzRefusal;
}

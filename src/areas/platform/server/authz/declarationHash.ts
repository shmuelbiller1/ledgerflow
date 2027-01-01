import { createHash } from 'node:crypto';
import { canonicalDeclaration, type ActionDeclaration } from '../../domain/authz/definition';

/** SHA-256 of a declaration's canonical form. The pinned map keeps this hash per action. */
export function declarationHash(declaration: ActionDeclaration): string {
  return createHash('sha256').update(canonicalDeclaration(declaration)).digest('hex');
}

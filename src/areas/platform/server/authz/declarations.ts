import fs from 'node:fs';
import path from 'node:path';
import type { ActionDeclaration } from '../../domain/authz/definition';
import { parseSensitiveFieldRegistry, type SensitiveFieldRegistry } from '../../domain/authz/sensitiveFields';
import { PLATFORM_AUTHZ_ACTIONS } from '../../domain/authz/actions';
import { PURCHASES_AUTHZ_ACTIONS } from '../../../purchases/server';
import { PAYROLL_AUTHZ_ACTIONS } from '../../../payroll/server';
import { ACCOUNTING_AUTHZ_ACTIONS } from '../../../accounting/server';
import { SALES_AUTHZ_ACTIONS } from '../../../sales/server';
import { COMMAND_AUTHZ_ACTIONS } from './commandActions.generated';

/** All declared actions, each declared once. Regenerated into the pinned map by the generator. */
export function allDeclaredActions(): ActionDeclaration[] {
  return [
    ...PLATFORM_AUTHZ_ACTIONS,
    ...PURCHASES_AUTHZ_ACTIONS,
    ...PAYROLL_AUTHZ_ACTIONS,
    ...ACCOUNTING_AUTHZ_ACTIONS,
    ...SALES_AUTHZ_ACTIONS,
    ...COMMAND_AUTHZ_ACTIONS,
  ];
}

const declared = new Map<string, ActionDeclaration>();
for (const declaration of allDeclaredActions()) {
  if (!declaration || typeof declaration.id !== 'string') throw new Error('A declared action is malformed');
  if (declared.has(declaration.id)) throw new Error(`Action ${declaration.id} is declared more than once`);
  declared.set(declaration.id, declaration);
}

export function getDeclaredAction(id: string): ActionDeclaration | undefined {
  return declared.get(id);
}

export function declaredActionIds(): string[] {
  return [...declared.keys()].sort((a, b) => a.localeCompare(b));
}

let cachedSensitiveFields: SensitiveFieldRegistry | undefined;

/** Load the pinned sensitive-field registry from docs/security/sensitive-fields.json. */
export function loadSensitiveFieldRegistry(): SensitiveFieldRegistry {
  if (!cachedSensitiveFields) {
    const file = path.resolve(process.cwd(), 'docs/security/sensitive-fields.json');
    cachedSensitiveFields = parseSensitiveFieldRegistry(JSON.parse(fs.readFileSync(file, 'utf8')));
  }
  return cachedSensitiveFields;
}

/** Test-only: drop the cache so a test can prove a broken registry throws. */
export function resetSensitiveFieldRegistryCacheForTests(): void {
  if (process.env.NODE_ENV !== 'test') throw new Error('resetSensitiveFieldRegistryCacheForTests is for tests only');
  cachedSensitiveFields = undefined;
}

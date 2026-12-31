// Share the Zod namespace across the application instead of emitting a separate external
// namespace wrapper for every schema module. This is the same Zod API and constructors.
import * as z from 'zod';
export { z };

// Immutable field validators reused without adding, dropping or changing any input constraint.
export const optionalId200 = z.string().min(1).max(200).optional();
export const optionalText200 = z.string().max(200).optional();
export const trimmedId200 = z.string().trim().min(1).max(200);
export const isoDayShape = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
export const trimmedLabel120 = z.string().trim().min(1).max(120);
export const optionalText100 = z.string().max(100).optional();
export const optionalText500 = z.string().max(500).optional();
export const optionalTrimmedLabel120 = z.string().trim().min(1).max(120).optional();
export const nonnegativeSafeInteger = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
export const optionalTrimmedText200 = z.string().trim().max(200).optional();
export const nonnegativeInteger = z.number().int().nonnegative();
export const optionalText300 = z.string().max(300).optional();
export const optionalTrimmedLabel160 = z.string().trim().min(1).max(160).optional();
export const optionalIsoDayShape = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional();

export const recordId = trimmedId200.refine(id => !id.includes('/'), 'Id cannot contain a slash');

// More exact immutable primitives, shared without weakening their differing contracts.
export const nonempty = z.string().min(1);
export const id200 = z.string().min(1).max(200);
export const optionalText = z.string().optional();
export const optionalAny = z.unknown().optional();
export const optionalBool = z.boolean().optional();
export const optionalNonempty = z.string().min(1).optional();
/** The legacy body's workspace: the runner refuses one that is not the workspace it runs in. */
export const legacyWorkspace = { workspaceId: optionalNonempty };
export const trimmedText = z.string().trim();
export const trimmedNonempty = z.string().trim().min(1);
export const integer = z.number().int();
export const positiveInt = z.number().int().positive();
export const positiveNumber = z.number().positive();
export const optionalDict = z.record(z.string(), z.unknown()).optional();
export const unknownDict = z.record(z.string(), z.unknown());

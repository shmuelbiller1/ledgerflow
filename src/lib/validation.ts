// Share the Zod namespace across the application instead of emitting a separate external
// namespace wrapper for every schema module. This is the same Zod API and constructors.
export * as z from 'zod';

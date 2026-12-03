/** Types for scripts/currency-reporter.mjs (a node:test reporter: test events in, JSON lines out). */
export interface ReporterEvent { type: string; data?: Record<string, unknown> }
export default function currencyReporter(source: AsyncIterable<ReporterEvent> | Iterable<ReporterEvent>): AsyncGenerator<string>;

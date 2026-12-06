import { useState } from 'react';
import { AlertTriangle, RotateCw, X } from 'lucide-react';
import type { SaveFailure } from '../../lib/saveRetry';

interface SaveRetryBannerProps {
  failure: SaveFailure | null | undefined;
  onRetry: () => void | Promise<unknown>;
  onDismiss?: () => void;
  busy?: boolean;
}

/**
 * F-8: the banner a form shows after a save that never reached the server. It says the input
 * is kept, names the failure, and offers Retry (the same save, sent again). It renders nothing
 * for a failure the server answered with a refusal: retrying a refusal is not an option, and
 * the toast already said why.
 *
 * `role="status"` (not alert): the toast already announced the failure; this is the persistent
 * affordance on the form itself, read politely by screen readers.
 */
export function SaveRetryBanner({ failure, onRetry, onDismiss, busy = false }: SaveRetryBannerProps) {
  const [running, setRunning] = useState(false);
  if (!failure || !failure.retryable) return null;
  const locked = busy || running;
  const noun =
    failure.operation === 'create' ? 'save' : failure.operation === 'update' ? 'update' : 'save';
  return (
    <div
      role="status"
      data-save-retry-banner
      className="flex flex-col gap-2 rounded-xl border border-[var(--warn)]/50 bg-[var(--warn)]/10 px-4 py-3"
    >
      <div className="flex items-start gap-2">
        <AlertTriangle size={18} className="mt-0.5 shrink-0 text-[var(--warn)]" aria-hidden="true" />
        <div className="min-w-0 flex-1 text-sm">
          <p className="font-semibold text-[var(--text)]">
            The {noun} didn't go through.
          </p>
          <p className="mt-1 text-xs text-[var(--muted)]">
            {failure.message} Your input is kept on this form — send it again when you're ready.
          </p>
        </div>
      </div>
      <div className="flex items-center gap-2 pl-6">
        <button
          type="button"
          disabled={locked}
          onClick={async () => {
            if (locked) return;
            setRunning(true);
            try {
              await onRetry();
            } catch {
              // Hook/caller records the failure and keeps the form open.
            } finally {
              setRunning(false);
            }
          }}
          className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--line)] bg-[var(--surface)] px-3 py-1.5 text-sm font-medium text-[var(--text)] min-h-[44px] disabled:opacity-50"
        >
          <RotateCw size={15} aria-hidden="true" />
          Retry the {noun}
        </button>
        {onDismiss ? (
          <button
            type="button"
            disabled={locked}
            onClick={onDismiss}
            className="inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm font-medium text-[var(--muted)] min-h-[44px] disabled:opacity-50"
          >
            <X size={15} aria-hidden="true" />
            Dismiss
          </button>
        ) : null}
      </div>
    </div>
  );
}

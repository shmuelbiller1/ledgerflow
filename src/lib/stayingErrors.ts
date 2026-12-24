import { toast } from 'sonner';

/** An error that was on the screen this long has been seen: it does not follow the person to another page. */
const SEEN_AFTER_MS = 4000;

const plainError = toast.error;
const open = new Map<string | number, number>();

/**
 * P2-27: an error message stays until the person closes it, so nobody misses why something was not saved because they
 * looked away for four seconds. Messages about what went well still leave by themselves. The same error twice is one
 * message, not a pile; a caller that names its own `duration` or `id` keeps it.
 */
export function keepErrorsOnScreen(): void {
  toast.error = (message, options) => {
    const id = options?.id ?? (typeof message === 'string' ? `error:${message}` : undefined);
    const shown = plainError(message, {
      duration: Infinity, ...options, ...(id === undefined ? {} : { id }),
      onDismiss: closed => { open.delete(closed.id); options?.onDismiss?.(closed); },
    });
    open.set(shown, Date.now());
    return shown;
  };
}

/** The person went to another page: errors from the one before are closed, except one that has only just appeared. */
export function closeSeenErrors(now = Date.now()): void {
  for (const [id, since] of open) if (now - since >= SEEN_AFTER_MS) { open.delete(id); toast.dismiss(id); }
}

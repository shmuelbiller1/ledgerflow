import { useRef } from 'react';

/** One id for each thing being done, kept while the same request is tried again, so that a lost answer cannot make it happen twice. */
export function useOperationIds() {
  const operationIds = useRef(new Map<string, { payload: string; id: string }>());
  const operationIdFor = (key: string, payload: unknown) => {
    const fingerprint = JSON.stringify(payload);
    const previous = operationIds.current.get(key);
    if (previous?.payload === fingerprint) return previous.id;
    const id = crypto.randomUUID();
    operationIds.current.set(key, { payload: fingerprint, id });
    return id;
  };
  const clearOperationId = (key: string) => { operationIds.current.delete(key); };
  return { operationIdFor, clearOperationId };
}

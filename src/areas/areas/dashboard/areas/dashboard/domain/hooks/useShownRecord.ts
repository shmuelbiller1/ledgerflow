import { useEffect } from 'react';
import type { RecordRef } from '../lib/recordLinks';
import { useUIStore } from '../stores/useUIStore';

/** Says which record's page is on screen, for as long as it is (EASY-7: the star bookmarks that record). */
export function useShownRecord(type: RecordRef['type'], id: string): void {
  useEffect(() => {
    const shown = { type, id };
    useUIStore.setState({ shownRecord: shown });
    return () => { if (useUIStore.getState().shownRecord === shown) useUIStore.setState({ shownRecord: null }); };
  }, [type, id]);
}

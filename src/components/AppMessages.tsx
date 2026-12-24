import { useEffect } from 'react';
import { Toaster } from 'sonner';
import { closeSeenErrors, keepErrorsOnScreen } from '../lib/stayingErrors';
import { useUIStore } from '../stores/useUIStore';
import { startupWords } from '../locales/areas/startup';

keepErrorsOnScreen();

/** Every short message of the program is shown here, in one style. */
export function AppMessages({ quiet = false }: { quiet?: boolean }) {
  const page = useUIStore(state => state.activeTab);
  useEffect(() => { closeSeenErrors(); }, [page]);
  return (
    <Toaster containerAriaLabel={startupWords.t('app.messages')} theme="light" position="top-right" expand={false} richColors closeButton
      toastOptions={{ closeButtonAriaLabel: startupWords.t('app.closeMessage') }} className={quiet ? 'opacity-0 pointer-events-none' : ''} />
  );
}

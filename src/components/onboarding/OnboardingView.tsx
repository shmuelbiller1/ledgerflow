import FirstHourGuide from './FirstHourGuide';
import { onboardingScreensWords } from '../../locales/areas/onboarding-screens';
import { useArea } from '../../locales/useArea';

export default function OnboardingView() {
  const t = useArea(onboardingScreensWords);
  return (
    <div className="w-full max-w-4xl mx-auto p-4 sm:p-6 space-y-5 text-[var(--text)]">
      <header className="space-y-2">
        <h1 className="text-2xl font-bold">{t('onboardingView.startYourBooks')}</h1>
        <p className="text-sm text-[var(--muted)]">{t('onboardingView.chooseYourAccountsThenWork')}</p>
      </header>
      <FirstHourGuide />
    </div>
  );
}

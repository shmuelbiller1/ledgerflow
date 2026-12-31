import { appShared } from '../locales/areas/app-shared';
/**
 * Notices by email (S-18): each person chooses whether the bell's notices also reach them by email:
 * not at all (the default), each one as it happens, or one summary a day of what they have not read.
 * The emails themselves: noticeEmailBody.ts (the server's), which the bell does not download.
 */
export type NotificationEmailMode = 'off' | 'immediate' | 'daily';
export const EMAIL_MODES: NotificationEmailMode[] = ['off', 'immediate', 'daily'];
export const EMAIL_MODE_LABEL: Record<NotificationEmailMode, string> = {
  get off() { return appShared.t('notificationEmail.noEmailsBellOnly'); },
  get immediate() { return appShared.t('notificationEmail.emailEachNoticeAsHappens'); },
  get daily() { return appShared.t('notificationEmail.oneEmailDayWhatI'); },
};

export function emailMode(value: unknown): NotificationEmailMode {
  return EMAIL_MODES.includes(value as NotificationEmailMode) ? value as NotificationEmailMode : 'off';
}

/**
 * Countries whose businesses can be paid through a platform in one of them. Stripe lets a platform pass a customer's
 * payment on only within this group (US, Canada, UK, Switzerland, European Economic Area); elsewhere an account could be
 * opened, and the customer's payment would then fail. To be proven in Stripe's sandbox before launch (LB-04).
 */
export const ONLINE_PAYMENT_COUNTRIES = [
  'AT', 'BE', 'BG', 'CA', 'CH', 'CY', 'CZ', 'DE', 'DK', 'EE', 'ES', 'FI', 'FR', 'GB', 'GR', 'HR', 'HU', 'IE', 'IT', 'LT', 'LU',
  'LV', 'MT', 'NL', 'NO', 'PL', 'PT', 'RO', 'SE', 'SI', 'SK', 'US',
] as const;

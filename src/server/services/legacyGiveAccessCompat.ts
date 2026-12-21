/**
 * B6/C7 (#1335): the legacy `/api/v1/admin/give-access` write path is retired.
 *
 * The route stays mounted for callers and tests, but refuses every request with HTTP 410 and
 * names the canonical replacement. It performs no write, no audit and no grant/admin/plan
 * mutation. The canonical paths are:
 *  - grants (tester/complimentary, scope, expiry, explicit AI credits): /api/v1/admin/platform-grants
 *  - commercial plan override (pro/growth/free): POST /api/v1/admin/plan-overrides
 *  - platform-admin role change: PUT /api/v1/admin/users/:userId/role
 */
export const LEGACY_GIVE_ACCESS_STATUS = 410;
export const LEGACY_GIVE_ACCESS_CODE = 'LEGACY_GIVE_ACCESS_RETIRED';

export interface LegacyGiveAccessRefusal {
  status: typeof LEGACY_GIVE_ACCESS_STATUS;
  body: {
    status: 'error';
    code: typeof LEGACY_GIVE_ACCESS_CODE;
    message: string;
    replacements: Record<string, string>;
  };
}

export function legacyGiveAccessRefusal(): LegacyGiveAccessRefusal {
  return {
    status: LEGACY_GIVE_ACCESS_STATUS,
    body: {
      status: 'error',
      code: LEGACY_GIVE_ACCESS_CODE,
      message: 'The legacy give-access endpoint is retired. Use the canonical grant, plan-override or admin-role endpoints.',
      replacements: {
        grants: 'POST /api/v1/admin/platform-grants',
        preview: 'POST /api/v1/admin/platform-grants/preview',
        revoke: 'POST /api/v1/admin/platform-grants/:grantId/revoke',
        extend: 'POST /api/v1/admin/platform-grants/:grantId/extend',
        planOverride: 'POST /api/v1/admin/plan-overrides',
        adminRole: 'PUT /api/v1/admin/users/:userId/role',
      },
    },
  };
}

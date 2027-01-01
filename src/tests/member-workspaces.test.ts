import test from 'node:test';
import assert from 'node:assert/strict';
import { isWorkspaceMember } from '../hooks/useLedgerData';
import { isWorkspaceMemberData } from '../server/db/firestore';
import { roleInWorkspace } from '../server/middleware/requireLedgerWriter';
import { workspaceMemberIds } from '../areas/platform/domain/workspaceMembership';

// An invited member must see the book in their list; otherwise opening it bounced them back to their own
// book on every update (the screen emptied and redrew). Same rule as the database's lf_ws_role.
test('a book is in my list when I own it, have a role in it, or am an extra owner', () => {
  assert.equal(isWorkspaceMember({ uid: 'me' }, 'me'), true);
  assert.equal(isWorkspaceMember({ uid: 'other', roles: { me: 'bookkeeper' } }, 'me'), true);
  assert.equal(isWorkspaceMember({ uid: 'other', admins: { me: true } }, 'me'), true);
});

test('a book I am not in stays out, even if the database lets a platform admin read it', () => {
  assert.equal(isWorkspaceMember({ uid: 'other' }, 'me'), false);
  assert.equal(isWorkspaceMember({ uid: 'other', roles: { someone: 'viewer' } }, 'me'), false);
  assert.equal(isWorkspaceMember({ uid: 'other', roles: { me: null } as never }, 'me'), false);
  assert.equal(isWorkspaceMember({ uid: 'other', admins: { me: false } }, 'me'), false);
});

test('a platform-admin directory row alone is not workspace membership', () => {
  const workspace = { uid: 'owner', members: ['owner'], roles: { owner: 'owner' } };
  const verifiedAdmin = { uid: 'staff-admin', admin: true, role: 'admin', platformAdminDirectoryChecked: true };
  assert.equal(isWorkspaceMemberData(workspace, verifiedAdmin, 'ws'), false);
  assert.equal(roleInWorkspace(workspace, 'staff-admin'), 'viewer');
  assert.equal(isWorkspaceMember(workspace, 'staff-admin'), false);
});

test('an explicit member list, legacy fallback, and additional owners use one membership rule', () => {
  const workspace = {
    uid: 'owner',
    members: ['owner', 'viewer'],
    roles: { viewer: 'viewer', ghost: 'bookkeeper' },
    admins: { coowner: true },
  };
  assert.equal(isWorkspaceMember(workspace, 'ghost'), false, 'a stale role does not restore membership');
  assert.equal(isWorkspaceMemberData(workspace, { uid: 'ghost' }, 'ws'), false);
  assert.equal(roleInWorkspace(workspace, 'ghost'), 'viewer');
  assert.equal(isWorkspaceMember(workspace, 'viewer'), true);
  assert.equal(roleInWorkspace(workspace, 'viewer'), 'viewer');
  assert.equal(isWorkspaceMember(workspace, 'coowner'), true);
  assert.equal(roleInWorkspace(workspace, 'coowner'), 'owner');
  assert.deepEqual(workspaceMemberIds(workspace), ['owner', 'viewer', 'coowner']);

  const legacy = { uid: 'owner', roles: { late: 'accountant' } };
  assert.equal(isWorkspaceMember(legacy, 'late'), true, 'roles remain the fallback without members');
  assert.equal(roleInWorkspace(legacy, 'late'), 'accountant');
  assert.deepEqual(workspaceMemberIds(legacy), ['owner', 'late']);

  const emptyMembers = { uid: 'owner', members: [], roles: { ghost: 'owner' } };
  assert.equal(isWorkspaceMember(emptyMembers, 'ghost'), false, 'an empty list is still authoritative');
  assert.equal(roleInWorkspace(emptyMembers, 'ghost'), 'viewer');
});

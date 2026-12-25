// Identical help text shared by command descriptions, never an authorization decision.
// Keep distinct variants distinct: generated command artifact parity pins every word.
export const workspaceMissing = { code: 'WORKSPACE_NOT_FOUND', when: 'The workspace no longer exists.', next: 'Choose an existing workspace.' };
export const signInRequired = { code: 'UNAUTHENTICATED', when: 'The request has no signed-in person.', next: 'Sign in and run the command again.' };
export const ownerOrAccountantRequired = { code: 'FORBIDDEN', when: 'The caller is not an owner or an accountant.', next: 'Ask an owner or an accountant.' };
export const writerRoleRequired = { code: 'ROLE_REQUIRED', when: 'The caller is not an owner, accountant, or bookkeeper.', next: 'Ask a workspace owner to grant an appropriate role.' };
export const viewerForbidden = { code: 'FORBIDDEN', when: 'The caller is a viewer.', next: 'Ask an owner, accountant or bookkeeper.' };
export const writingRoleRequired = { code: 'FORBIDDEN', when: 'The caller is not an owner, accountant or bookkeeper.', next: 'Ask a workspace owner for a writing role.' };
export const bookkeeperForbidden = { code: 'FORBIDDEN', when: 'The caller is a bookkeeper or a viewer.', next: 'Ask an owner or an accountant.' };
export const workspaceNotFound = { code: 'NOT_FOUND', when: 'The workspace is not found.', next: 'Check the workspace.' };
export const writerRoleWithoutComma = { code: 'ROLE_REQUIRED', when: 'The caller is not an owner, accountant or bookkeeper.', next: 'Ask a workspace owner to grant an appropriate role.' };
export const groupNotFound = { code: 'NOT_FOUND', when: 'The group is not yours or does not exist.', next: 'List your groups and use one of them.' };
export const ownerRoleRequired = { code: 'ROLE_REQUIRED', when: 'The caller is not an owner.', next: 'Ask a workspace owner.' };

/** For the lists that take `opened`, the list as the caller read it (`mergeSavedList`). */
export const changedByBoth = { code: 'CONFLICT', when: 'Somebody saved one of these entries after `opened` was read, and this save changes the same entry.', next: 'Read the list again and send the change on top of it.' } as const;

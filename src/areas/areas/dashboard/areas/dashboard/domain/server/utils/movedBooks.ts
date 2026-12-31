/** What still works in books that wait to be deleted. */
export const PENDING_DELETION_ALLOWED = new Set(['workspace.canceldeletion', 'workspace.retention']);

/** What still works in books that moved to another home currency: who may read them, keeping or deleting them, and going back. */
const MOVED_ALLOWED = new Set(['workspace.reopenmoved', 'workspace.canceldeletion', 'workspace.scheduledeletion', 'workspace.retention', 'workspace.invite', 'workspace.revokeinvite',
  'workspace.addmember', 'workspace.removemember', 'workspace.updaterole', 'invite.accept', 'security.twostep', 'apikey.revoke', 'auditlog.append', 'notification.read', 'presence.beat', 'presence.leave',
  'support.ticket', 'support.message', 'support.reply', 'support.status', 'query.ask', 'query.reply', 'query.close', 'portal.linkrevoke', 'vendor.portallinkrevoke', 'integration.gmaildisconnect']);

/** Everything else would change books that are read only (#1319 ANY-8 b). */
export const worksInMovedBooks = (commandName: string): boolean => MOVED_ALLOWED.has(commandName);

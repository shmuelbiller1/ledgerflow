/**
 * Shared fake-mail harness for the email inbox suites (K-35): an in-memory database double seeded with
 * two workspaces and their receiving addresses, a fake Resend client whose received mail and attachment
 * bytes the test controls, a recording mail transport, and the record seeds both suites build on.
 * Split out of `email-inbox-service.test.ts` when the reply tests moved to `email-inbox-replies.test.ts`
 * (the 800-line lint ceiling); behaviour is unchanged.
 */
import { floQualityMemoryDb } from './floQualityMemoryDb';
import { setMailTransportForTests, type MailMessage } from '../../server/services/mailer';
import {
  setEmailAddress,
  type EmailConversationRecord, type EmailMessageRecord, type ResendInboundClient, type ResendReceivedEmail, type SaveInboundDocument,
} from '../../areas/email/server/emailInboxService';

process.env.RESEND_INBOUND_DOMAIN = 'inbox.example.test';

export const PDF = Buffer.from('%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<<>>\n%%EOF\n');
// A real 1x1 PNG: the shared check reads a picture to its end, so magic bytes alone no longer pass.
export const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII=', 'base64');

export const WS = 'ws-inbox-a';
export const OTHER_WS = 'ws-inbox-b';
export const ADDRESS = 'billing42@inbox.example.test';

export interface Harness {
  db: ReturnType<typeof floQualityMemoryDb>['db'];
  saved: Array<Parameters<SaveInboundDocument>[0]>;
  downloads: string[];
  sent: MailMessage[];
  client: ResendInboundClient;
  saveDocument: SaveInboundDocument;
  received: Map<string, ResendReceivedEmail>;
}

export async function harness(): Promise<Harness> {
  const { db } = floQualityMemoryDb();
  await db.collection('workspaces').doc(WS).set({ id: WS, uid: 'owner-1', currency: 'USD', roles: {}, members: ['owner-1'] });
  await db.collection('workspaces').doc(OTHER_WS).set({ id: OTHER_WS, uid: 'owner-2', currency: 'USD', roles: {}, members: ['owner-2'] });
  await setEmailAddress(db, { workspaceId: WS, uid: 'owner-1', localPart: 'billing42' });
  await setEmailAddress(db, { workspaceId: OTHER_WS, uid: 'owner-2', localPart: 'other99' });

  const saved: Harness['saved'] = [];
  const downloads: string[] = [];
  const sent: MailMessage[] = [];
  const received = new Map<string, ResendReceivedEmail>();
  const client: ResendInboundClient = {
    async fetchReceived(emailId) {
      const found = received.get(emailId);
      if (!found) throw new Error(`unknown fake email ${emailId}`);
      return found;
    },
    async fetchAttachmentBytes(_emailId, attachment) {
      downloads.push(attachment.id);
      if (attachment.filename.endsWith('.png')) return PNG;
      if (attachment.filename.endsWith('.html')) return Buffer.from('<html><body>not a kept file</body></html>');
      if (attachment.filename.endsWith('.xlsx')) return Buffer.from('PK\x03\x04fake spreadsheet bytes');
      return PDF;
    },
  };
  const saveDocument: SaveInboundDocument = async dev => { saved.push(dev); return `doc-${saved.length}`; };
  setMailTransportForTests(async message => {
    sent.push(message);
    return { delivered: true, provider: 'test', messageId: 'provider-sent-1' };
  });
  return { db, saved, downloads, sent, client, saveDocument, received };
}

export const notice = (emailId: string, to: string[] = [ADDRESS]) => ({ type: 'email.received', data: { email_id: emailId, to } });

export const PASS_AUTH = 'mx.test; spf=pass smtp.mailfrom=a@x.test; dkim=pass header.d=x.test; dmarc=pass header.from=x.test';

export const seedMessage = (over: Partial<EmailMessageRecord> & { id: string }): EmailMessageRecord => {
  const row: EmailMessageRecord = {
    workspaceId: WS, conversationId: '', direction: 'in', status: 'processed',
    messageIdHeader: '', inReplyTo: '', references: [], from: { address: 'a@x.test', name: '' },
    to: [ADDRESS], cc: [], subject: 's', textBody: 't', htmlBody: '', receivedAt: '2026-01-01T00:00:00.000Z',
    auth: { spf: 'pass', dkim: 'pass', dmarc: 'pass' }, warnings: [], links: [], attachments: [],
    ...over,
  };
  // Real writes carry the pagination sort key; seeds do the same so paging walks the real cursors.
  return { ...row, sortKey: over.sortKey ?? `${row.receivedAt}#${row.id}` };
};

export const seedConversation = (over: Partial<EmailConversationRecord> & { id: string }): EmailConversationRecord => {
  const row: EmailConversationRecord = {
    workspaceId: WS, subject: 's', snippet: 't', lastFrom: 'a@x.test',
    lastMessageAt: '2026-01-01T00:00:00.000Z', createdAt: '2026-01-01T00:00:00.000Z',
    linkedCustomerId: null, linkedVendorId: null, linkedInvoiceId: null, linkedBillId: null,
    ...over,
  };
  return { ...row, sortKey: over.sortKey ?? `${row.lastMessageAt}#${row.id}` };
};

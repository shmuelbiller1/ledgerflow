import { useDialog } from '../../hooks/useDialog';
import React, { useState } from 'react';
import { X, ShieldCheck, FileText, Lock } from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';

import { BRAND_NAME } from '../../config/brand';
import { POLICY_UPDATED_LABEL, POLICY_VERSION } from '../../lib/legal/policy';

interface LegalSection { title: string; body: string[] }

const TERMS: LegalSection[] = [
  { title: `1. What this is`, body: [
    `${BRAND_NAME} is accounting software in private beta. These terms apply when you create an account or use ${BRAND_NAME}. By ticking the box at sign-up you agree to them and to the Privacy Policy. If you sign up for a business, you confirm you may agree for it.`,
  ] },
  { title: `2. It is a beta`, body: [
    `${BRAND_NAME} is still being built. Features change, and mistakes can happen.`,
    `Keep your original records (receipts, bank statements, invoices) and check important figures before you rely on them for taxes, payroll, loans or decisions.`,
    `${BRAND_NAME} is not a tax adviser, accountant or auditor. Its reports and its assistant Flo help you; they do not replace professional advice.`,
  ] },
  { title: `3. Your data is yours`, body: [
    `You own everything you put into your books. You can export it at any time and delete your workspace from Settings.`,
    `We use your data only to run the service for you, as described in the Privacy Policy. We do not sell it.`,
  ] },
  { title: `4. Flo, the AI assistant`, body: [
    `Flo reads your books to answer questions and can prepare drafts. It never posts anything by itself: you review and accept every change.`,
    `AI answers can be wrong. Check figures before acting on them.`,
  ] },
  { title: `5. Plans, credits and payments`, body: [
    `The Free plan costs nothing. Paid plans are billed monthly in US dollars through Stripe, per workspace. AI credits are used when Flo or other AI features work for you; the Billing page shows your balance.`,
    `Prices and plan limits can change. We will tell you before a change affects what you pay.`,
  ] },
  { title: `6. Using it fairly`, body: [
    `Keep your password and devices safe, and turn on two-step sign-in. Do not use the service for fraud or anything illegal, and do not try to get around its limits or reach other people's data.`,
  ] },
  { title: `7. Ending`, body: [
    `You can stop at any time by deleting your workspace or account. We may suspend an account that breaks these terms or puts others at risk, and we will tell you why where we can.`,
  ] },
  { title: `8. Liability`, body: [
    `As far as the law allows, ${BRAND_NAME} is provided as it is, and we are not liable for indirect losses such as lost profit or lost data. Nothing in these terms removes rights you have by law.`,
  ] },
  { title: `9. Changes`, body: [
    `When these terms or the Privacy Policy change in a way that matters, we will ask you to read and agree again the next time you sign in.`,
  ] },
];

const PRIVACY: LegalSection[] = [
  { title: `1. In short`, body: [
    `We collect what we need to run your books and keep your account safe. We do not sell your data or use it for advertising. We do not use your books or conversations to train AI models. You can export or delete your data.`,
  ] },
  { title: `2. What we collect`, body: [
    `Account details: your email, name if you give it, how you signed in, and security settings such as two-step sign-in.`,
    `Your books: everything you enter or import, such as transactions, invoices, bills, contacts, bank statements, receipts and files.`,
    `Usage and technical data: sign-in times, the device and browser you use, errors, and how long requests take.`,
    `Optional crash reports, which you can turn off in Settings, Security, Crash reports.`,
  ] },
  { title: `3. Why we use it`, body: [
    `To run the service: show your reports, keep your books balanced, send the emails you ask for, and take payments.`,
    `To keep it safe: detect abuse and investigate security problems.`,
    `To fix and improve it, as described in section 5.`,
  ] },
  { title: `4. Flo and other AI features`, body: [
    `When you ask Flo a question or scan a receipt, the parts of your books needed for that answer are sent through our AI gateway (Arena) to the AI model provider that answers it, only to produce that answer. We do not use your data to train AI models ourselves. Arena and each model provider handle and keep request data under their own terms.`,
    `For every Flo answer we keep usage numbers: which model answered, how long it took, what it cost, and whether it worked. These numbers contain no question text, answer text, amounts or names. We keep them for 90 days.`,
  ] },
  { title: `5. Helping us improve Flo`, body: [
    `Feedback: you can rate any Flo answer with thumbs up or down, or report a problem. You choose what to share and can preview it first. A shared conversation is kept for 30 days after the report is closed.`,
    `Cleaned diagnostics on the Free plan: when this feature starts, Free plan accounts help improve Flo by default. Before anything is saved, names, amounts, account and card numbers, tax IDs, emails, phone numbers and addresses are replaced with placeholders such as [CUSTOMER_1] and [AMOUNT_1]. Cleaned copies are kept for 30 days. You can turn this off in Settings at any time.`,
    `On paid plans this happens only when you report a problem or choose to turn it on.`,
    `If cleaning fails, nothing but the usage numbers is kept. Cleaned text is still treated as confidential.`,
  ] },
  { title: `6. Who else handles your data`, body: [
    `We use a small number of service providers, only to run the service: Supabase (database and sign-in), Vercel (hosting), Stripe (payments), Arena and the AI model providers it routes to (Flo and receipt reading), and bank-feed providers only if you connect a bank. They may process data in other countries, under their own security and data-protection terms.`,
    `We share data with others only when you ask us to (for example, inviting your accountant), or when the law requires it.`,
  ] },
  { title: `7. Who on our side can see it`, body: [
    `Your data is protected by sign-in, workspace roles and database rules. Staff do not browse your books. Support sees only what you share with a report. In an emergency, such as a security incident, access is limited, time-bound and logged.`,
  ] },
  { title: `8. How long we keep it`, body: [
    `Your books and account: until you delete them. Some records may be kept longer where the law requires it.`,
    `Flo usage numbers: 90 days. Cleaned diagnostics: 30 days. Shared reports: 30 days after they are closed. Security logs: as long as needed to protect the service. During the beta, automatic deletion on these schedules is still being set up.`,
    `Backups are overwritten on their normal schedule after deletion.`,
  ] },
  { title: `9. Your choices and rights`, body: [
    `You can see, correct, export and delete your data from Settings, and turn off crash reports and Flo diagnostics.`,
    `Depending on where you live (for example the EU, UK or Israel), you may have more rights, such as objecting to some uses or complaining to a data-protection authority. To use them, send a request through Report a problem.`,
  ] },
  { title: `10. Cookies`, body: [
    `We use cookies and similar storage to keep you signed in and remember your settings. Anything optional is asked for in the cookie notice.`,
  ] },
  { title: `11. Children`, body: [
    `${BRAND_NAME} is for adults running a business or their own finances. You must be 18 or older to use it.`,
  ] },
  { title: `12. Changes and contact`, body: [
    `If this policy changes in a way that matters, we will ask you to read and agree again. For questions or requests, use Report a problem in the app.`,
  ] },
];
interface LegalModalProps {
  isOpen: boolean;
  onClose: () => void;
  initialTab?: 'terms' | 'privacy';
}

export default function LegalModal({ isOpen, onClose, initialTab = 'terms' }: LegalModalProps) {
  const { dialogProps: overlayDialogProps, titleId: overlayTitleId } = useDialog(onClose, isOpen);
  const [activeTab, setActiveTab] = useState<'terms' | 'privacy'>(initialTab);

  if (!isOpen) return null;

  return (
    <AnimatePresence>
      <div {...overlayDialogProps} className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4">
        <motion.div
          initial={{ opacity: 0, scale: 0.95, y: 10 }}
          animate={{ opacity: 1, scale: 1, y: 0 }}
          exit={{ opacity: 0, scale: 0.95, y: 10 }}
          className="bg-[var(--panel)] border border-[var(--line)] rounded-2xl shadow-2xl w-full max-w-3xl overflow-hidden flex flex-col max-h-[85vh]"
        >
          {/* Header */}
          <div className="flex items-center justify-between p-6 border-b border-[var(--line)] bg-[var(--surface)]/50">
            <div className="flex items-center gap-3">
              <div className="p-2.5 bg-[var(--brass-soft)] text-[var(--brass-text)] rounded-xl">
                {activeTab === 'privacy' ? <ShieldCheck size={20} /> : <FileText size={20} />}
              </div>
              <div>
                <h2 id={overlayTitleId} className="text-lg font-bold text-[var(--text)]">
                  {activeTab === 'privacy' ? 'Privacy Policy' : 'Terms of Service'}
                </h2>
                <p className="text-xs text-[var(--muted)] font-medium">Written in plain words. Questions? Use Report a problem.</p>
              </div>
            </div>
            <button
              onClick={onClose}
              className="min-h-11 min-w-11 inline-flex items-center justify-center p-2 text-[var(--muted)] hover:text-[var(--text)] hover:bg-[var(--surface)] rounded-lg transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus)]"
              aria-label="Close modal"
            >
              <X size={18} />
            </button>
          </div>

          {/* Navigation Tabs */}
          <div className="flex border-b border-[var(--line)] bg-[var(--surface)]/30 px-6 gap-6 text-sm font-semibold text-[var(--muted)]">
            <button
              onClick={() => setActiveTab('terms')}
              className={`py-3 border-b-2 transition-all flex items-center gap-2 ${
                activeTab === 'terms'
                  ? 'border-[var(--brass)] text-[var(--brass-text)] font-bold'
                  : 'border-transparent text-[var(--muted)] hover:text-[var(--text)]'
              }`}
            >
              <FileText size={16} />
              Terms of Service
            </button>
            <button
              onClick={() => setActiveTab('privacy')}
              className={`py-3 border-b-2 transition-all flex items-center gap-2 ${
                activeTab === 'privacy'
                  ? 'border-[var(--brass)] text-[var(--brass-text)] font-bold'
                  : 'border-transparent text-[var(--muted)] hover:text-[var(--text)]'
              }`}
            >
              <ShieldCheck size={16} />
              Privacy Policy
            </button>
          </div>

          {/* Content Body */}
          <div className="p-6 overflow-y-auto space-y-6 text-sm text-[var(--muted)] leading-relaxed font-sans">
            <p className="text-xs text-[var(--muted)]">Last updated {POLICY_UPDATED_LABEL} &middot; version {POLICY_VERSION}</p>
            {(activeTab === 'terms' ? TERMS : PRIVACY).map(section => (
              <section key={section.title}>
                <h3 className="text-base font-bold text-[var(--text)] mb-2">{section.title}</h3>
                {section.body.map((line, i) => <p key={line} className={i ? "mt-2" : undefined}>{line}</p>)}
              </section>
            ))}
          </div>

          {/* Footer */}
          <div className="p-4 bg-[var(--surface)] border-t border-[var(--line)] flex items-center justify-between">
            <div className="flex items-center gap-2 text-xs text-[var(--muted)] font-medium">
              <Lock size={12} />
              <span>Version {POLICY_VERSION}</span>
            </div>
            <button
              onClick={onClose}
              className="px-5 py-2 bg-[var(--contrast-bg)] text-[var(--contrast-fg)] hover:brightness-95 rounded-xl font-bold text-xs transition-colors"
              aria-label="Close">
              Close
            </button>
          </div>
        </motion.div>
      </div>
    </AnimatePresence>
  );
}

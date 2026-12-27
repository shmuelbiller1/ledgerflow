import { runNamedCommand } from '../../lib/commandByName';
import React, { useState, useEffect, useMemo, useRef, useId } from 'react';
import { 
  Headphones, 
  Send, 
  Plus, 
  Clock, 
  CheckCircle2, 
  AlertCircle, 
  User, 
  ChevronLeft,
  ChevronDown,
  ChevronUp,
  MessageSquare,
  ArrowLeft,
  Bug,
  Copy,
  Check
} from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';
import { useAuthStore } from '../../stores/useAuthStore';
import { useSupportStore } from '../../stores/useSupportStore';
import { useCurrentRole } from '../../hooks/useCurrentRole';
import { useSupportData } from '../../hooks/useSupportData';
import { SupportTicket, Priority } from '../../types';
import { getLatestErrorDiagnostic } from '../../lib/errorTracker';
import { format } from 'date-fns';
import { cn } from '../../lib/utils';
import { useTimeout } from '../../hooks/useTimeout';
import { Labelled } from '../ui/Labelled';
import AttachmentsPanel from '../common/AttachmentsPanel';
import { maskCardNumbers } from '../../lib/cardNumberMask';
import {
  FEEDBACK_TAGS,
  type FeedbackTag,
  loadFeedbackTags,
  toggleFeedbackTag,
  ticketFeedbackTags,
  toggledServerTags,
} from '../../lib/feedbackTriage';
import { toast } from 'sonner';
import { copyText } from '../../lib/clipboard';
import { secureId } from '../../lib/secureId';
import { useScreenText } from '../../lib/i18n/screenText';
import { SUPPORT_VIEW_TEXT } from '../../lib/i18n/screens/supportViewText';
import { supportWords } from '../../locales/areas/support';
import { useArea } from '../../locales/useArea';
import { shortMoment } from '../../lib/monthTitle';

/** shown when a diagnostic carries no release; a version, the same in both languages */
const UNKNOWN_RELEASE = 'v1.0.0';

export default function SupportView() {
  const words = useArea(supportWords);
  const formId = useId();
  const supportText = useScreenText(SUPPORT_VIEW_TEXT);
  const filterLabel: Record<string, string> = {
    all: supportText('supportView.filter.all', 'All'),
    open: supportText('supportView.filter.open', 'Open'),
    pending_support: supportText('supportView.filter.pending_support', 'Pending support'),
    resolved: supportText('supportView.filter.resolved', 'Resolved'),
  };
  const statusLabel: Record<string, string> = {
    open: supportText('supportView.status.open', 'open'),
    pending_support: supportText('supportView.status.pending_support', 'pending support'),
    pending_user: supportText('supportView.status.pending_user', 'pending user'),
    resolved: supportText('supportView.status.resolved', 'resolved'),
    closed: supportText('supportView.status.closed', 'closed'),
  };
  const priorityLabel: Record<string, string> = {
    low: supportText('supportView.priority.low', 'Low'),
    normal: supportText('supportView.priority.normal', 'Normal'),
    high: supportText('supportView.priority.high', 'High'),
  };
  const priorityOf: Record<string, string> = {
    low: supportText('supportView.priorityOf.low', 'low Priority'),
    normal: supportText('supportView.priorityOf.normal', 'normal Priority'),
    high: supportText('supportView.priorityOf.high', 'high Priority'),
  };
  const { user, getCurrentWorkspace } = useAuthStore();
  const currentWorkspace = getCurrentWorkspace();
  const { 
    tickets, 
    messages, 
    selectedTicketId, 
    setSelectedTicketId,
  } = useSupportStore();
  
  // Real-time sync
  useSupportData();

  const [isCreating, setIsCreating] = useState(false);
  const [newTicketSubject, setNewTicketSubject] = useState('');
  const [newTicketPriority, setNewTicketPriority] = useState<Priority>('normal');
  const [initialMessage, setInitialMessage] = useState('');
  const [messageInput, setMessageInput] = useState('');
  const [isSending, setIsSending] = useState(false);
  const [adminFilter, setAdminFilter] = useState<'all' | 'open' | 'pending_support' | 'resolved'>('all');
  const [tagFilter, setTagFilter] = useState<FeedbackTag | 'all'>('all');
  const [tagRevision, setTagRevision] = useState(0);
  const localTags = useMemo(
    () => (tagRevision >= 0 ? loadFeedbackTags(currentWorkspace?.id) : {}),
    [currentWorkspace?.id, tagRevision],
  );
  const [selectedDiagnosticId, setSelectedDiagnosticId] = useState<string | null>(null);
  const [showDiagnosticsDetail, setShowDiagnosticsDetail] = useState(false);
  const [copiedTrace, setCopiedTrace] = useState(false);
  // the ticket on screen now: a copy that settles after the reader moved on must not report on the new one
  const shownTicketId = useRef(selectedTicketId);
  useEffect(() => { shownTicketId.current = selectedTicketId; }, [selectedTicketId]);
  const { setSafeTimeout } = useTimeout();

  const latestError = getLatestErrorDiagnostic();

  const messagesEndRef = useRef<HTMLDivElement>(null);

  const scrollToBottom = () => {
    messagesEndRef.current?.scrollIntoView?.({ behavior: 'smooth' });
  };

  useEffect(() => {
    scrollToBottom();
  }, [messages, selectedTicketId]);

  const isAdmin = useAuthStore(s => s.isAdmin);
  const role = useCurrentRole();
  const canTriage = Boolean(isAdmin || role === 'owner');
  // G-15: platform support's tags live on the ticket (every device); others keep this browser's marks
  const ticketTags = useMemo(
    () => Object.fromEntries(tickets.map(t => [t.id, ticketFeedbackTags(t, localTags, isAdmin)])),
    [tickets, localTags, isAdmin],
  );

  // Filter tickets
  const filteredTickets = tickets.filter(t => {
    if (!isAdmin && t.workspaceId !== currentWorkspace?.id) {
      return false;
    }
    if (canTriage) {
      if (adminFilter === 'open' && t.status !== 'open') return false;
      if (adminFilter === 'pending_support' && t.status !== 'pending_support') return false;
      if (adminFilter === 'resolved' && t.status !== 'resolved') return false;
      if (tagFilter !== 'all' && !(ticketTags[t.id] || []).includes(tagFilter)) return false;
    }
    return true;
  }).sort((a, b) => new Date(b.lastMessageAt).getTime() - new Date(a.lastMessageAt).getTime());

  const selectedTicket = tickets.find(t => t.id === selectedTicketId);
  const activeMessages = messages.filter(m => m.ticketId === selectedTicketId)
    .sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime());

  const handleCreateTicket = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newTicketSubject.trim() || !initialMessage.trim() || !currentWorkspace) return;

    setIsSending(true);
    try {
      const ticketId = secureId('ticket-');
      if (!ticketId) throw new Error(words('supportView.secureRandomIdentifiersUnavailable'));
      const safeSubject = maskCardNumbers(newTicketSubject);
      const safeInitialMessage = maskCardNumbers(initialMessage);
      // The buffer can change (or be cleared on a scope change) without this
      // form rendering again. Never send a replacement for the selected error.
      const currentError = getLatestErrorDiagnostic();
      const attachment = currentError?.errorLogId && currentError.errorLogId === selectedDiagnosticId ? currentError : null;

      // `support.ticket` opens the ticket AND its first message in one transaction: the ticket can no longer exist
      // without the description, and the row's owner and workspace come from the session rather than the tab
      await runNamedCommand('support.ticket', {
        id: ticketId,
        subject: safeSubject,
        body: safeInitialMessage,
        priority: newTicketPriority,
        ...(attachment ? {
          errorLogId: attachment.errorLogId,
          errorDiagnostics: attachment.diagnostics,
        } : {}),
      }, { workspaceId: currentWorkspace.id });

      setIsCreating(false);
      setNewTicketSubject('');
      setInitialMessage('');
      setSelectedTicketId(ticketId);
    } catch (err) {
      console.error(err);
      toast.error(supportText('supportView.failedCreate', 'Failed to create ticket'));
    } finally {
      setIsSending(false);
    }
  };

  const handleSendMessage = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!messageInput.trim() || !selectedTicketId || !currentWorkspace) return;

    setIsSending(true);
    const textToSend = maskCardNumbers(messageInput.trim());
    try {
      // one command: the message and the ticket's unread flags and stage move together, so a reply can never be
      // stored without the list knowing it arrived
      await runNamedCommand('support.message', {
        ticketId: selectedTicketId,
        body: textToSend,
        authorRole: isAdmin ? 'admin' : 'user',
      }, { workspaceId: currentWorkspace.id });

      setMessageInput('');
    } catch (err) {
      console.error(err);
      toast.error(supportText('supportView.failedSend', 'Failed to send message'));
    } finally {
      setIsSending(false);
    }
  };

  /** The last status the server is known to have, while changes of a ticket are on their way. */
  const savedStatus = useRef(new Map<string, { status: SupportTicket['status']; open: number }>());

  const updateStatus = async (status: SupportTicket['status']) => {
    const ticketId = selectedTicketId;
    const before = useSupportStore.getState().tickets.find(ticket => ticket.id === ticketId)?.status;
    if (!ticketId || !before || !canTriage) return;
    const saved = savedStatus.current.get(ticketId) || { status: before, open: 0 };
    saved.open += 1;
    savedStatus.current.set(ticketId, saved);
    const show = (next: SupportTicket['status'], onlyFrom?: SupportTicket['status']) => useSupportStore.setState(prev => ({
      tickets: prev.tickets.map(ticket =>
        ticket.id === ticketId && (!onlyFrom || ticket.status === onlyFrom) ? { ...ticket, status: next } : ticket,
      ),
    }));
    show(status);
    try {
      await runNamedCommand('support.status', { ticketId, status }, { workspaceId: currentWorkspace?.id || '' });
      saved.status = status;
    } catch (err) {
      console.error(err);
      // nothing was saved: a ticket must not stay "done" on screen (a newer status set meanwhile is left alone)
      show(saved.status, status);
      toast.error(supportText('supportView.failedStatus', 'Failed to update status'));
    } finally {
      saved.open -= 1;
      if (!saved.open) savedStatus.current.delete(ticketId);
    }
  };

  const toggleTag = async (ticket: SupportTicket, tag: FeedbackTag) => {
    if (!isAdmin) { toggleFeedbackTag(currentWorkspace?.id, ticket.id, tag); setTagRevision(v => v + 1); return; }
    const tags = toggledServerTags(ticket.tags, ticketTags[ticket.id] || [], tag);
    const key = tag.toLowerCase();
    const added = tags.includes(key);
    useSupportStore.setState(prev => ({ tickets: prev.tickets.map(t => (t.id === ticket.id ? { ...t, tags } : t)) }));
    try {
      await runNamedCommand('support.tags', { ticketId: ticket.id, tags }, { workspaceId: ticket.workspaceId });
    } catch (err) {
      // undo only this switch, on the tags as they are now (a later switch may have been saved meanwhile)
      useSupportStore.setState(prev => ({
        tickets: prev.tickets.map(t => {
          if (t.id !== ticket.id) return t;
          const now = (t.tags || []).filter(x => x !== key);
          return { ...t, tags: added ? now : [...now, key] };
        }),
      }));
      toast.error(supportText('supportView.tagsNotSaved', 'The tags were not saved: {reason}', { reason: err instanceof Error ? err.message : String(err) }));
    }
  };

  const copyDiagnostics = () => {
    if (!selectedTicket?.errorDiagnostics?.stack) return;
    const ticketId = selectedTicket.id;
    void copyText(selectedTicket.errorDiagnostics.stack).then(ok => {
      if (shownTicketId.current !== ticketId) return;
      if (!ok) { toast.error(supportText('supportView.copyBlocked', 'The browser blocked copying. Select the trace below and copy it by hand.')); return; }
      setCopiedTrace(true);
      setSafeTimeout(() => setCopiedTrace(false), 2000);
    });
  };

  return (
    <div className="flex h-full bg-[var(--surface)] dark:bg-[var(--elevated)] overflow-hidden">
      {/* Sidebar: Ticket List */}
      <div className={cn(
        "w-full md:w-80 border-r bg-[var(--panel)] flex flex-col",
        selectedTicketId && "hidden md:flex"
      )}>
        <div className="p-4 border-b flex items-center justify-between bg-[var(--panel)] sticky top-0 z-10">
          <h1 className="text-xl font-bold text-[var(--text)]">{supportText('supportView.title', 'Support')}</h1>
          {!isAdmin && (
            <button 
              aria-label={supportText('supportView.create', 'Create support ticket')}
              onClick={() => { setSelectedDiagnosticId(null); setIsCreating(true); }}
              className="p-2 bg-[var(--brass)] text-[var(--on-brass)] rounded-lg hover:bg-[var(--brass-hover)] transition-colors"
            >
              <Plus aria-hidden="true" className="w-5 h-5" />
            </button>
          )}
        </div>

        {canTriage && (
          <div className="p-4 border-b bg-[var(--surface)] dark:bg-[var(--elevated)] space-y-2">
            <div className="flex gap-2 overflow-x-auto" role="group" aria-label={supportText('supportView.filterStatus', 'Filter support tickets by status')}>
              {(['all', 'open', 'pending_support', 'resolved'] as const).map(f => (
                <button
                  key={f}
                  type="button"
                  onClick={() => setAdminFilter(f)}
                  className={cn(
                    "px-3 py-1 min-h-11 rounded-full text-xs font-medium whitespace-nowrap transition-colors",
                    adminFilter === f ? "bg-[var(--brass-soft)] text-[var(--brass-text)]" : "bg-[var(--panel)] text-[var(--muted)] border border-[var(--line)]"
                  )}
                >
                  {filterLabel[f]}
                </button>
              ))}
            </div>
            <div className="flex gap-1.5 overflow-x-auto" role="group" aria-label={supportText('supportView.filterTag', 'Filter support tickets by tag')}>
              <button
                type="button"
                onClick={() => setTagFilter('all')}
                className={cn(
                  "px-2.5 py-1 min-h-11 rounded-full text-xs font-medium whitespace-nowrap",
                  tagFilter === 'all' ? "bg-[var(--contrast-bg)] text-[var(--contrast-fg)]" : "bg-[var(--panel)] text-[var(--text)] border border-[var(--line)]"
                )}
              >
                {supportText('supportView.allTags', 'All tags')}
              </button>
              {FEEDBACK_TAGS.map(tag => (
                <button
                  key={tag}
                  type="button"
                  onClick={() => setTagFilter(tag)}
                  className={cn(
                    "px-2.5 py-1 min-h-11 rounded-full text-xs font-medium whitespace-nowrap",
                    tagFilter === tag ? "bg-[var(--contrast-bg)] text-[var(--contrast-fg)]" : "bg-[var(--panel)] text-[var(--text)] border border-[var(--line)]"
                  )}
                >
                  {tag}
                </button>
              ))}
            </div>
          </div>
        )}

        <div className="flex-1 overflow-y-auto">
          {filteredTickets.length === 0 ? (
            <div className="p-8 text-center text-[var(--muted)]">
              <Headphones aria-hidden="true" className="w-12 h-12 mx-auto mb-4 opacity-20" />
              <p>{supportText('supportView.none', 'No support tickets found.')}</p>
            </div>
          ) : (
            filteredTickets.map(ticket => (
              <button
                key={ticket.id}
                onClick={() => setSelectedTicketId(ticket.id)}
                className={cn(
                  "w-full p-4 border-b text-left hover:bg-[var(--surface)] transition-colors relative",
                  selectedTicketId === ticket.id && "bg-[var(--brass-soft)] border-r-4 border-r-blue-600"
                )}
              >
                <div className="flex justify-between items-start mb-1">
                  <span className="text-sm font-semibold text-[var(--text)] line-clamp-1">
                    {ticket.subject}
                  </span>
                  <span className={cn(
                    "px-2 py-0.5 rounded text-xs font-bold uppercase",
                    ticket.status === 'open' && "bg-[var(--pos)]/10 text-[var(--pos)]",
                    ticket.status === 'pending_support' && "bg-[var(--warn-soft)] text-[var(--warn)]",
                    ticket.status === 'pending_user' && "bg-[var(--brass-soft)] text-[var(--brass-text)]",
                    ticket.status === 'resolved' && "bg-[var(--surface)] dark:bg-[var(--elevated)] text-[var(--text)]"
                  )}>
                    {statusLabel[ticket.status] ?? ticket.status.replace('_', ' ')}
                  </span>
                </div>
                <div className="flex items-center text-xs text-[var(--muted)] gap-2">
                  <Clock aria-hidden="true" className="w-3 h-3" />
                  {shortMoment(new Date(ticket.lastMessageAt))}
                  {ticket.errorDiagnostics && (
                    <span className="inline-flex items-center gap-1 text-xs text-[var(--neg)] font-medium bg-[var(--neg)]/10 px-1.5 py-0.5 rounded border border-[var(--neg)]/30">
                      <Bug aria-hidden="true" className="w-2.5 h-2.5" /> {supportText('supportView.stack', 'Stack')}
                    </span>
                  )}
                </div>
                {((!isAdmin && ticket.unreadForUser) || (isAdmin && ticket.unreadForAdmin)) && (
                  <div className="absolute top-4 right-4 w-2 h-2 bg-[var(--brass)] rounded-full" />
                )}
              </button>
            ))
          )}
        </div>
      </div>

      {/* Main: Chat or Creation */}
      <div className={cn(
        "flex-1 flex flex-col bg-[var(--surface)] dark:bg-[var(--elevated)] relative",
        !selectedTicketId && !isCreating && "hidden md:flex items-center justify-center"
      )}>
        <AnimatePresence mode="wait">
          {isCreating ? (
            <motion.div 
              key="creating"
              initial={{ opacity: 0, y: 20 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -20 }}
              className="flex-1 max-w-2xl w-full mx-auto p-6"
            >
              <div className="bg-[var(--panel)] rounded-2xl shadow-xl border p-8">
                <div className="flex items-center gap-4 mb-8">
                  <button onClick={() => setIsCreating(false)} aria-label={supportText('supportView.back', 'Back to support tickets')} className="p-2 hover:bg-[var(--surface)] rounded-full">
                    <ArrowLeft aria-hidden="true" className="w-6 h-6" />
                  </button>
                  <h2 className="text-2xl font-bold">{supportText('supportView.newTicket', 'New Support Ticket')}</h2>
                </div>

                <form onSubmit={handleCreateTicket} className="space-y-6">
                  <div>
                    <Labelled labelClassName="block text-sm font-medium text-[var(--text)] mb-2" label={supportText('supportView.subject', 'Subject')}>
                      <input
                        type="text"
                        required
                        maxLength={200}
                        value={newTicketSubject}
                        onChange={e => setNewTicketSubject(e.target.value)}
                        className="input-field w-full px-4 py-3 border rounded-xl focus:ring-2 focus:border-[var(--focus)] outline-none"
                        placeholder={supportText('supportView.subjectPlaceholder', 'e.g. Encountered error during bank reconcile')}
                      />
                    </Labelled>
                  </div>

                  <div>
                    <div id={`${formId}-priority`} className="block text-sm font-medium text-[var(--text)] mb-2">{supportText('supportView.priority', 'Priority')}</div>
                    <div role="group" aria-labelledby={`${formId}-priority`} className="flex gap-4">
                      {(['low', 'normal', 'high'] as const).map(p => (
                        <button
                          key={p}
                          type="button"
                          aria-pressed={newTicketPriority === p}
                          onClick={() => setNewTicketPriority(p)}
                          className="option-state flex-1 py-3 rounded-lg border border-[var(--line)] bg-[var(--panel)] text-sm font-medium text-[var(--text)] hover:border-[var(--brass-line)]"
                        >
                          {priorityLabel[p]}
                        </button>
                      ))}
                    </div>
                  </div>

                  {latestError?.errorLogId && (
                    <div className="p-4 bg-[var(--warn-soft)] rounded-xl border border-[var(--warn-line)] text-sm">
                      <div className="flex items-start gap-3">
                        <Bug aria-hidden="true" className="w-5 h-5 text-[var(--warn)] mt-0.5 flex-shrink-0" />
                        <div className="flex-1">
                          <p className="font-semibold text-[var(--warn)]">{supportText('supportView.recentError', 'Recent application error detected')}</p>
                          <p className="text-xs text-[var(--warn)] mt-1 font-mono truncate">{latestError.diagnostics.message}</p>
                          <label htmlFor={`${formId}-diagnostics`} className="flex min-h-11 items-center gap-2 mt-3 cursor-pointer text-xs font-medium text-[var(--warn)]">
                            <input
                              id={`${formId}-diagnostics`}
                              type="checkbox"
                              checked={selectedDiagnosticId === latestError.errorLogId}
                              onChange={e => setSelectedDiagnosticId(e.currentTarget.checked ? latestError.errorLogId : null)}
                              className="rounded border-[var(--warn-line)] text-[var(--brass-text)] dark:text-[var(--brass-text)] focus:border-[var(--focus)]"
                            />
                            {supportText('supportView.attachError', 'Attach error stack trace and release diagnostics to this report')}
                          </label>
                        </div>
                      </div>
                    </div>
                  )}

                  <div>
                    <Labelled labelClassName="block text-sm font-medium text-[var(--text)] mb-2" label={supportText('supportView.message', 'Message')}>
                      <textarea
                        required
                        maxLength={5000}
                        value={initialMessage}
                        onChange={e => setInitialMessage(e.target.value)}
                        rows={5}
                        className="input-field w-full px-4 py-3 border rounded-xl focus:ring-2 focus:border-[var(--focus)] outline-none resize-none"
                        placeholder={supportText('supportView.messagePlaceholder', 'Describe what happened, steps to reproduce, or what you were trying to accomplish...')}
                      />
                    </Labelled>
                  </div>

                  <button
                    type="submit"
                    disabled={isSending}
                    className="w-full py-4 bg-[var(--brass)] text-[var(--on-brass)] rounded-xl font-bold shadow-lg hover:bg-[var(--brass-hover)] transition-all disabled:opacity-50"
                  >
                    {isSending ? supportText('supportView.creating', 'Creating...') : supportText('supportView.createTicket', 'Create Ticket')}
                  </button>
                </form>
              </div>
            </motion.div>
          ) : selectedTicket ? (
            <motion.div 
              key="chat"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              className="flex-1 flex flex-col"
            >
              {/* Chat Header */}
              <div className="bg-[var(--panel)] border-b p-4 flex items-center justify-between sticky top-0 z-20 shadow-sm">
                <div className="flex items-center gap-4">
                  <button onClick={() => setSelectedTicketId(null)} aria-label={supportText('supportView.back', 'Back to support tickets')} className="md:hidden p-2">
                    <ChevronLeft aria-hidden="true" className="w-6 h-6" />
                  </button>
                  <div>
                    <h3 className="font-bold text-[var(--text)] line-clamp-1">{selectedTicket.subject}</h3>
                    <div className="flex items-center gap-2 text-xs text-[var(--muted)]">
                      <span>{supportText('supportView.id', 'ID: {id}', { id: selectedTicket.id })}</span>
                      <span>•</span>
                      <span className="capitalize">{priorityOf[selectedTicket.priority] ?? selectedTicket.priority}</span>
                    </div>
                  </div>
                </div>
                
                {canTriage && (
                  <div className="flex flex-wrap gap-2">
                    <button 
                      type="button"
                      onClick={() => updateStatus('resolved')}
                      className="px-3 py-1.5 min-h-11 bg-[var(--pos)]/10 text-[var(--pos)] rounded-lg text-xs font-bold flex items-center gap-1 hover:bg-[var(--pos)]/10"
                    >
                      <CheckCircle2 aria-hidden="true" className="w-3.5 h-3.5" />
                      {supportText('supportView.markDone', 'Mark done')}
                    </button>
                    <button 
                      type="button"
                      onClick={() => updateStatus('closed')}
                      className="px-3 py-1.5 min-h-11 bg-[var(--surface)] dark:bg-[var(--elevated)] text-[var(--text)] rounded-lg text-xs font-bold flex items-center gap-1 hover:bg-[var(--elevated)]"
                    >
                      <AlertCircle aria-hidden="true" className="w-3.5 h-3.5" />
                      {supportText('supportView.close', 'Close')}
                    </button>
                  </div>
                )}
              </div>

              {canTriage && (
                <div className="bg-[var(--panel)] border-b px-4 py-2 flex flex-wrap items-center gap-1.5" role="group" aria-label={supportText('supportView.triageTags', 'Ticket triage tags')}>
                  <span className="text-xs font-semibold text-[var(--muted)] mr-1">{supportText('supportView.tags', 'Tags:')}</span>
                  {FEEDBACK_TAGS.map(tag => {
                    const active = (ticketTags[selectedTicket.id] || []).includes(tag);
                    return (
                      <button
                        key={tag}
                        type="button"
                        aria-pressed={active}
                        onClick={() => void toggleTag(selectedTicket, tag)}
                        className="option-state px-2.5 py-1 min-h-11 rounded-lg text-xs font-medium border border-[var(--line)] bg-[var(--surface)] text-[var(--text)] hover:bg-[var(--elevated)] transition-colors"
                      >
                        {tag}
                      </button>
                    );
                  })}
                </div>
              )}

              {/* Diagnostic Error Panel if attached */}
              {selectedTicket.errorDiagnostics && (
                <div className="bg-[var(--surface)] text-[var(--faint)] border-b border-[var(--line)] text-xs px-4 py-3">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2 font-mono">
                      <Bug aria-hidden="true" className="w-4 h-4 text-[var(--neg)]" />
                      <span className="text-[var(--neg)] font-semibold">{supportText('supportView.trace', 'Diagnostic Trace:')}</span>
                      <span className="truncate max-w-md text-[var(--faint)]">{selectedTicket.errorDiagnostics.message}</span>
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="bg-[var(--surface)] text-[var(--faint)] px-2 py-0.5 rounded font-mono text-xs">
                        {selectedTicket.errorDiagnostics.release || UNKNOWN_RELEASE}
                      </span>
                      <button 
                        onClick={() => setShowDiagnosticsDetail(!showDiagnosticsDetail)}
                        className="text-[var(--faint)] hover:text-[var(--contrast-fg)] flex items-center gap-1 py-0.5 px-1.5 rounded hover:brightness-95"
                      >
                        {showDiagnosticsDetail ? <ChevronUp aria-hidden="true" className="w-3.5 h-3.5" /> : <ChevronDown aria-hidden="true" className="w-3.5 h-3.5" />}
                        {showDiagnosticsDetail ? supportText('supportView.hide', 'Hide') : supportText('supportView.details', 'Details')}
                      </button>
                    </div>
                  </div>

                  {showDiagnosticsDetail && (
                    <div className="mt-3 pt-3 border-t border-[var(--line)] font-mono space-y-2">
                      <div>
                        <span className="text-[var(--muted)]">{supportText('supportView.url', 'URL:')} </span>
                        <span className="text-[var(--faint)]">{selectedTicket.errorDiagnostics.url || '/'}</span>
                      </div>
                      {selectedTicket.errorDiagnostics.stack && (
                        <div>
                          <div className="flex items-center justify-between mb-1">
                            <span className="text-[var(--muted)]">{supportText('supportView.stackTrace', 'Stack trace:')}</span>
                            <button 
                              onClick={copyDiagnostics}
                              className="text-xs text-[var(--brass-text)] hover:text-[var(--brass-text)] flex items-center gap-1"
                            >
                              {copiedTrace ? <Check aria-hidden="true" className="w-3 h-3 text-[var(--pos)]" /> : <Copy aria-hidden="true" className="w-3 h-3" />}
                              {copiedTrace ? supportText('supportView.copied', 'Copied') : supportText('supportView.copy', 'Copy')}
                            </button>
                          </div>
                          <pre className="p-2.5 bg-black/60 rounded text-xs text-[var(--neg)] overflow-x-auto max-h-40 whitespace-pre-wrap">
                            {selectedTicket.errorDiagnostics.stack}
                          </pre>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}

              {/* BO-05: screenshots and files kept with the ticket (feedback adds its screenshot here) */}
              <AttachmentsPanel target={{ collection: 'supportTickets', id: selectedTicket.id, label: words('supportView.ticket', { subject: selectedTicket.subject }) }} workspaceId={selectedTicket.workspaceId} className="mx-4 mt-3" />

              {/* Chat Messages */}
              <div className="flex-1 overflow-y-auto p-4 space-y-4">
                {activeMessages.map((msg) => {
                  const isOwn = msg.authorUid === user?.uid;
                  return (
                    <div key={msg.id} className={cn(
                      "flex",
                      isOwn ? "justify-end" : "justify-start"
                    )}>
                      <div className={cn(
                        "max-w-[85%] md:max-w-[70%] rounded-2xl p-4 shadow-sm",
                        isOwn ? "bg-[var(--brass)] text-[var(--on-brass)] rounded-tr-none" : "bg-[var(--panel)] border text-[var(--text)] rounded-tl-none"
                      )}>
                        {!isOwn && (
                          <div className="flex items-center gap-1.5 mb-1 text-xs font-bold uppercase tracking-wider text-[var(--muted)]">
                            <User aria-hidden="true" className="w-3 h-3" />
                            {msg.authorRole === 'admin' ? supportText('supportView.agent', 'Support Agent') : supportText('supportView.user', 'User')}
                          </div>
                        )}
                        <p className="text-sm whitespace-pre-wrap break-words">{msg.body}</p>
                        <div className={cn(
                          "text-xs mt-2 opacity-60",
                          isOwn ? "text-right" : "text-left"
                        )}>
                          {format(new Date(msg.createdAt), 'HH:mm')}
                        </div>
                      </div>
                    </div>
                  );
                })}
                <div ref={messagesEndRef} />
              </div>

              {/* Chat Input */}
              {selectedTicket.status !== 'closed' && selectedTicket.status !== 'resolved' ? (
                <div className="p-4 bg-[var(--panel)] border-t">
                  <form onSubmit={handleSendMessage} className="flex gap-4">
                    <input
                      aria-label={supportText('supportView.reply', 'Reply to support ticket')}
                      type="text"
                      value={messageInput}
                      onChange={e => setMessageInput(e.target.value)}
                      placeholder={supportText('supportView.replyPlaceholder', 'Type your reply...')}
                      className="input-field flex-1 px-4 py-3 border rounded-xl focus:ring-2 focus:border-[var(--focus)] outline-none"
                    />
                    <button
                      aria-label={supportText('supportView.send', 'Send reply')}
                      type="submit"
                      disabled={isSending || !messageInput.trim()}
                      className="p-3 bg-[var(--brass)] text-[var(--on-brass)] rounded-xl shadow-md hover:bg-[var(--brass-hover)] transition-colors disabled:opacity-50"
                    >
                      <Send aria-hidden="true" className="w-6 h-6" />
                    </button>
                  </form>
                </div>
              ) : (
                <div className="p-6 bg-[var(--surface)] dark:bg-[var(--elevated)] text-center border-t border-[var(--line)]">
                  <p className="text-sm text-[var(--muted)] font-medium">
                    {supportText('supportView.closedNote', 'This ticket is {status}. Re-open it by sending a message?', { status: statusLabel[selectedTicket.status] ?? selectedTicket.status })}
                    {isAdmin && (
                      <button 
                        onClick={() => updateStatus('open')}
                        className="ml-2 text-[var(--brass-text)] dark:text-[var(--brass-text)] font-bold hover:underline"
                      >
                        {supportText('supportView.reopen', 'Re-open Ticket')}
                      </button>
                    )}
                  </p>
                </div>
              )}
            </motion.div>
          ) : (
            <motion.div 
              key="empty"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              className="flex flex-col items-center justify-center p-8 text-center"
            >
              <div className="w-20 h-20 bg-[var(--brass-soft)] rounded-3xl flex items-center justify-center mb-6">
                <MessageSquare aria-hidden="true" className="w-10 h-10 text-[var(--brass-text)] dark:text-[var(--brass-text)]" />
              </div>
              <h2 className="text-2xl font-bold text-[var(--text)] mb-2">{supportText('supportView.selectTicket', 'Select a ticket to view')}</h2>
              <p className="text-[var(--muted)] max-w-sm">
                {supportText('supportView.selectHelp', 'Choose a conversation from the list or create a new ticket to get help from our support team.')}
              </p>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </div>
  );
}

import { localeOf } from '../../locales/config';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { FlaskConical, Check, X, RotateCcw, AlertTriangle, RefreshCw, ArrowUp, ArrowDown, Pencil } from 'lucide-react';
import { toast } from 'sonner';
import { runCommand, ServerCommandError } from '../../lib/runCommand';
import { formatCurrency } from '../../lib/moneyFormat';
import { getLocalDateISO } from '../../lib/calendarDate';
import { useReviewLink } from '../../hooks/useReviewLink';
import { PreparedWork } from './PreparedWork';
import { AgentQuestions } from './AgentQuestions';
import { onDraftRequested, shareOpenDrafts, takeRequestedDraft, type OpenDraft } from '../../lib/draftToReview';
import { useAuthStore } from '../../stores/useAuthStore';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { RowTable } from '../ui/RowTable';
import { assistantDate, assistantErrorText, assistantTextIn, useAssistantText, type AssistantString, type AssistantText } from '../intelligence/assistantText';
import { useUiLanguage } from '../../lib/i18n/useUiLanguage';
import { displayDimensionName } from '../../lib/dimensionUtils';
import { uiLanguageNow } from '../../lib/i18n/uiLanguageNow';
import { useDialog } from '../../hooks/useDialog';
import SandboxStepEditor from './SandboxStepEditor';
import SandboxManifestPanel from './SandboxManifestPanel';
import type { ReviewManifestView } from '../../lib/reviewManifestContract';
import SandboxBulkEdit from './SandboxBulkEdit';
import { StepFilterBar, StepPager } from './SandboxStepFilter';
import { FILTER_FROM, useStepFilter } from './useStepFilter';
import {
  billFieldsOf, editableKind,
  type MoneyField, type MoneySummary, type ReviewBulkPatch, type ReviewPlan, type ReviewSelectionPlan, type ReviewStep, type SandboxReview,
  type SkippedStep, type StepPreview, type StepState,
} from '../../lib/sandboxReviewContract';
import { serverAnswer } from '../../locales/serverAnswer';
/**
 * The review screen: what the assistant proposed, kept apart from the books until the signed-in person
 * accepts it. The server calculates every count, eligible group, prerequisite, skipped reason and
 * amount; the screen displays them and sends the person's decision with the revision it was shown.
 * The typed editor saves only to the sandbox step route, never to a live record.
 */

type Review = SandboxReview;
type Step = ReviewStep;
/** One line of the trial balance route's answer (`computeTrialBalance`): whole cents. */
interface BalanceRow { id: string; name: string; code?: string; type: string; debit: number; credit: number; netSigned: number }
interface TrialBalance { accounts: BalanceRow[]; totalDebit: number; totalCredit: number; isBalanced: boolean }

/** In English; shown through the assistant's text table (A-286). */
const STATE_LABEL: Record<StepState, AssistantString> = {
  pending: 'Ready to accept', accepted: 'Accepted', rejected: 'Rejected', 'needs-recheck': 'Books changed: recheck', failed: 'Could not be rebuilt', undone: 'Undone',
};
const sectionTitleClass = 'text-sm font-semibold text-[var(--text)]';
const button = 'btn-tonal text-xs min-h-9 px-2.5';
const primary = 'btn-primary text-sm';

function parseReview(raw: unknown): Review {
  const body = raw as Review;
  if (!body || !Array.isArray(body.steps) || typeof body.revision !== 'string') throw new ServerCommandError(200, assistantTextIn(uiLanguageNow())('The sandbox could not be read'));
  return body;
}

/** The server's words, or a known refusal in the reader's language (A-286). */
function message(err: unknown): string {
  const language = uiLanguageNow();
  const t = assistantTextIn(language);
  if (err instanceof Error || err instanceof ServerCommandError) return assistantErrorText(err, t, language, 'The assistant could not answer.');
  return String(err);
}

function parseManifest(raw: unknown): ReviewManifestView {
  const body = raw as ReviewManifestView;
  if (!body || typeof body.id !== 'string' || !Array.isArray(body.groups)) throw new ServerCommandError(200, assistantTextIn(uiLanguageNow())('The frozen selection could not be read'));
  return body;
}

function parseManifestApprove(raw: unknown) {
  const body = raw as { receipt: ReviewManifestView['receipts'][number]; manifest: unknown };
  return { receipt: body.receipt, manifest: parseManifest(body.manifest) };
}

function parseTrialBalance(raw: unknown): TrialBalance {
  const body = raw as TrialBalance;
  if (!body || !Array.isArray(body.accounts)) throw new ServerCommandError(200, assistantTextIn(uiLanguageNow())('The trial balance could not be calculated'));
  return body;
}

function reasonText(t: AssistantText, entry: SkippedStep): string {
  switch (entry.reason) {
    case 'dimension-required': {
      const name = entry.message.replace(/^Choose\s+/i, '').trim();
      return name ? t('Choose {name}', { name }) : t('Choose project');
    }
    case 'duplicate': {
      const step = /step\s+(\S+)/.exec(entry.message)?.[1] ?? '';
      return entry.message.startsWith('Probable') ? t('Probable duplicate of step {step}', { step }) : t('Duplicate: same evidence as step {step}', { step });
    }
    case 'high-risk': return t('High-risk: confirm separately');
    case 'needs-recheck': return t('Books changed: recheck');
    case 'dependency': return t('Depends on an earlier step that is not ready');
    case 'not-selected': return t('Not selected');
    default: return serverAnswer(entry.message) || t('Not ready');
  }
}
function moneyList(amounts: MoneySummary[], field: MoneyField): string {
  return amounts.filter(row => row[field] !== 0).map(row => formatCurrency(row[field], row.currency)).join(' + ');
}

/** A calculated figure, marked unavailable when any step's posting cannot establish it. */
function amountText(amounts: MoneySummary[], field: MoneyField, fallbackCurrency: string, t: AssistantText): string {
  if (amounts.length === 0) return formatCurrency(0, fallbackCurrency);
  const calculated = moneyList(amounts, field);
  if (amounts.some(row => row.unestablishedFields.includes(field))) {
    return calculated ? `${calculated} + ${t('Unavailable')}` : t('Unavailable');
  }
  return calculated || formatCurrency(0, fallbackCurrency);
}

function notEstablishedSteps(amounts: MoneySummary[], byId: Map<string, Step>): string {
  return [...new Set(amounts.flatMap(row => row.unestablishedStepIds))]
    .map(id => { const row = byId.get(id); return row ? `${row.position}. ${row.preview.title}` : id; })
    .join(', ');
}

function sourceReferenceOf(step: Step): string {
  const wrapper = step.input && typeof step.input === 'object' ? step.input as Record<string, unknown> : undefined;
  const key = step.command === 'bill.create' ? 'bill' : step.command === 'invoice.create' ? 'invoice' : undefined;
  const doc = key && wrapper && typeof wrapper[key] === 'object' && wrapper[key] !== null ? wrapper[key] as Record<string, unknown> : undefined;
  const metadata = doc && typeof doc.metadata === 'object' && doc.metadata !== null ? doc.metadata as Record<string, unknown> : undefined;
  for (const name of ['sourceRef', 'sourceDocumentId', 'evidenceRef', 'externalId', 'messageId']) {
    const value = metadata?.[name];
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return '';
}

function propertyOf(step: Step, projects: Array<{ id: string; name?: string }>): string | null {
  if (step.command !== 'bill.create') return null;
  const fields = billFieldsOf(step.input);
  if (!fields) return null;
  if (!fields.projectId) return '';
  return projects.find(project => project.id === fields.projectId)?.name || fields.projectId;
}

/** Another person or workspace starts from nothing: the last person's draft is never on screen while theirs loads. */
export default function SandboxReviewView() {
  const uid = useAuthStore(s => s.user?.uid);
  const workspaceId = useAuthStore(s => s.currentWorkspaceId);
  const { link, leave } = useReviewLink();
  if (link?.draft && uid) return <PreparedWork key={`${uid}:${link.draft}`} link={link} onAll={leave} />;
  return <div className="space-y-4">{uid && workspaceId && <AgentQuestions key={`questions:${uid}:${workspaceId}`} workspaceId={workspaceId} />}<DraftReview key={`${uid}:${workspaceId}`} /></div>;
}

function DraftReview() {
  const workspace = useAuthStore(s => s.getCurrentWorkspace());
  const projects = useLedgerStore(s => s.projects) as Array<{ id: string; name?: string }>;
  const allAccounts = useLedgerStore(s => s.accounts) as Array<{ id: string; name?: string; type?: string; category?: string; code?: string }>;
  const accounts = useMemo(() => allAccounts.filter(account => ['expense', 'cost_of_goods', 'asset', 'liability', 'other_expense'].includes(account.type ?? '')), [allAccounts]);
  const t = useAssistantText();
  const language = useUiLanguage();
  const workspaceAxes = Array.isArray(workspace?.dimensions) ? workspace.dimensions : [];
  const projectAxis = workspaceAxes.find(axis => axis.id === 'project');
  const projectDimensionName = projectAxis?.name ? displayDimensionName(projectAxis) : t('Project');
  const when = (iso: string) => new Date(iso).toLocaleString(localeOf(language));
  const workspaceId = workspace?.id;
  const uid = useAuthStore(s => s.user?.uid);
  const [open, setOpen] = useState<OpenDraft[] | null>(null);
  const [sandboxId, setSandboxId] = useState<string>('');
  /** The draft that was asked for is no longer open: said, instead of quietly showing another one. */
  const [gone, setGone] = useState(false);
  const [review, setReview] = useState<Review | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [selectionPlan, setSelectionPlan] = useState<ReviewSelectionPlan | null>(null);
  const [selectionError, setSelectionError] = useState<string | null>(null);
  const [manifest, setManifest] = useState<ReviewManifestView | null>(null);
  const [manifests, setManifests] = useState<ReviewManifestView[]>([]);
  const [confirming, setConfirming] = useState<{ stepId: string; preview: StepPreview } | null>(null);
  const [previewing, setPreviewing] = useState<Step | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [editorDirty, setEditorDirty] = useState(false);
  // Everything chosen or opened belongs to one draft: another draft, however it came up, starts clean.
  const [choicesFor, setChoicesFor] = useState(sandboxId);
  if (choicesFor !== sandboxId) {
    setChoicesFor(sandboxId); setSelected(new Set()); setEditing(null); setEditorDirty(false);
    setPreviewing(null); setConfirming(null);
  }
  /** Edits not saved yet: a requested draft waits for them instead of throwing them away. */
  const unsaved = useRef(false);
  useEffect(() => { unsaved.current = editorDirty; }, [editorDirty]);
  const returnFocus = useRef<HTMLElement | null>(null);
  const rememberFocus = () => { returnFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null; };
  const closeDialog = useCallback(() => {
    setPreviewing(null);
    setConfirming(null);
    const back = returnFocus.current;
    returnFocus.current = null;
    window.setTimeout(() => { if (back?.isConnected) back.focus(); }, 0);
  }, []);
  const dialogOpen = previewing !== null || confirming !== null;
  const [books, setBooks] = useState<{ revision: string; data?: TrialBalance; error?: string } | null>(null);
  const base = workspaceId && sandboxId ? `/api/v1/workspaces/${workspaceId}/sandboxes/${sandboxId}` : '';

  const linkUsed = useRef(false);
  const [listTick, setListTick] = useState(0);
  const [reviewTick, setReviewTick] = useState(0);
  const refreshList = useCallback(() => setListTick(t => t + 1), []);
  const refresh = useCallback(() => { setListTick(t => t + 1); setReviewTick(t => t + 1); }, []);
  useEffect(() => onDraftRequested(() => {
    if (unsaved.current) toast.warning(assistantTextIn(uiLanguageNow())('Save or cancel your changes first. The other draft opens after that.'));
    else refresh(); // the steps too: the draft asked for may be the one on screen, with a new step in it
  }), [refresh]);
  useEffect(() => {
    if (!workspaceId || !uid) return;
    let on = true;
    runCommand<{ sandboxes: OpenDraft[] }>({ path: `/api/v1/workspaces/${workspaceId}/sandboxes` })
      .then(body => {
        if (!on) return;
        setOpen(body.sandboxes);
        shareOpenDrafts(workspaceId, uid, body.sandboxes);
        let requested = unsaved.current ? '' : takeRequestedDraft(workspaceId, uid);
        // Section E review link: /?sandboxId=…&workspaceId=… #sandbox-review opens that draft.
        // Used once: a later refresh keeps the draft the person has since picked.
        if (!requested && !linkUsed.current) {
          linkUsed.current = true;
          const link = new URLSearchParams(window.location.search);
          const linkWorkspace = link.get('workspaceId');
          const linkSandbox = link.get('sandboxId');
          if (linkSandbox && (!linkWorkspace || linkWorkspace === workspaceId)) requested = linkSandbox;
        }
        setGone(requested !== '' && !body.sandboxes.some(s => s.id === requested));
        setSandboxId(current => requested && body.sandboxes.some(s => s.id === requested) ? requested
          : current && body.sandboxes.some(s => s.id === current) ? current : ((body.sandboxes.find(s => s.pendingSteps > 0) ?? body.sandboxes[0])?.id || ''));
      })
      .catch(err => { if (on) setError(message(err)); });
    return () => { on = false; };
  }, [workspaceId, uid, listTick]);
  useEffect(() => {
    if (!base) return;
    let on = true;
    runCommand({ path: base, parse: parseReview })
      .then(next => { if (on) { setReview(next); setError(null); } })
      .catch(err => { if (on) setError(message(err)); });
    return () => { on = false; };
  }, [base, reviewTick]);
  useEffect(() => {
    if (!base) { setManifest(null); setManifests([]); return; }
    let on = true;
    runCommand<{ manifests: ReviewManifestView[] }>({ path: `${base}/manifests` })
      .then(body => { if (on) { const list = Array.isArray(body.manifests) ? body.manifests : []; setManifests(list); setManifest(list[0] ?? null); } })
      .catch(() => { /* no frozen list yet, or the list is unavailable */ });
    return () => { on = false; };
  }, [base]);
  const shownReview = review && base && review.id === sandboxId ? review : null;
  /** The server says which currency the draft is in; the workspace's own stands in while it loads. */
  const currency = shownReview?.context?.currency || workspace?.currency || '';
  const plan = shownReview?.plan ?? null;
  const revision = shownReview?.revision || '';

  const steps = useMemo(() => shownReview?.steps || [], [shownReview]);
  const activeSteps = useMemo(() => steps.filter(s => s.state !== 'accepted' && s.state !== 'rejected' && s.state !== 'undone'), [steps]);
  /** Any open step can be selected, to change or remove it; only these of them can be accepted. */
  const acceptIds = useMemo(() => {
    const open = new Set(plan ? [...plan.categories.ready, ...plan.categories.needsRecheck] : activeSteps.filter(s => s.state === 'pending' || s.state === 'needs-recheck').map(s => s.id));
    return [...selected].filter(id => open.has(id));
  }, [plan, activeSteps, selected]);

  // Server plan for the exact selection: prerequisites, records, steps, amounts and refusals.
  useEffect(() => {
    if (!base || !plan || acceptIds.length === 0) { setSelectionPlan(null); setSelectionError(null); return; }
    if (!revision) return;
    let on = true;
    const confirmRechecked = acceptIds.filter(id => shownReview?.steps.find(step => step.id === id)?.state === 'needs-recheck');
    runCommand({ path: `${base}/plan`, method: 'POST', body: { stepIds: acceptIds, ...(confirmRechecked.length ? { confirmRechecked } : {}), revision }, parse: parseReview })
      .then(next => { if (on) { setSelectionPlan(next.plan?.selected ?? null); setSelectionError(null); } })
      .catch(err => { if (on) { setSelectionPlan(null); setSelectionError(message(err)); } });
    return () => { on = false; };
  }, [base, plan, revision, acceptIds, shownReview]);

  // the same trial balance route as the Reports tab, run through the sandbox handle (SBX-1 read tool)
  useEffect(() => {
    if (!base || !revision) return;
    let on = true;
    const today = getLocalDateISO();
    runCommand({ path: `${base}/tools/run_report`, method: 'POST', body: { report: 'trial-balance', source: 'reports', params: { asOfDate: today } }, parse: parseTrialBalance })
      .then(data => { if (on) setBooks({ revision, data }); })
      .catch(err => { if (on) setBooks({ revision, error: message(err) }); });
    return () => { on = false; };
  }, [base, revision]);

  const act = async (work: () => Promise<Review | void>, done?: AssistantString) => {
    if (!dialogOpen) rememberFocus();
    setBusy(true);
    try {
      const next = await work();
      if (next) { setReview(next); refreshList(); } else refresh();
      const changed = next?.outcome === 'review-changed';
      if (changed) toast.warning(t('The books changed since review. Look at the marked steps, then accept again.'));
      else if (done) toast.success(t(done));
      if (!changed) setSelected(new Set());
    } catch (err) {
      const body = err instanceof ServerCommandError ? err.body as { code?: string; details?: { stepId?: string; preview?: StepPreview } } : undefined;
      if (body?.code === 'SANDBOX_HIGH_RISK_CONFIRM' && body.details?.stepId && body.details.preview) {
        setConfirming({ stepId: body.details.stepId, preview: body.details.preview });
      } else {
        toast.error(message(err));
        refresh();
      }
    } finally { setBusy(false); }
  };

  const accept = (stepIds?: string[], confirmHighRisk?: string) => review && act(async () => {
    const rechecked = (stepIds || []).filter(id => review.steps.find(s => s.id === id)?.state === 'needs-recheck');
    const next = await runCommand({ path: `${base}/accept`, method: 'POST', parse: parseReview,
      body: { revision: review.revision, ...(stepIds ? { stepIds } : {}), ...(rechecked.length ? { confirmRechecked: rechecked } : {}), ...(confirmHighRisk ? { confirmHighRisk } : {}) } });
    if (confirmHighRisk) closeDialog();
    return next;
  }, undefined);
  const reject = (stepIds?: string[]) => review && act(() => runCommand({ path: `${base}/reject`, method: 'POST', parse: parseReview, body: { revision: review.revision, ...(stepIds ? { stepIds } : {}) } }),
    stepIds ? 'Step removed from the draft' : 'Draft rejected');
  const undo = (stepId: string) => review && act(async () => {
    await runCommand({ path: `${base}/steps/${stepId}/undo`, method: 'POST' });
  }, 'Step undone');
  const openNew = () => workspaceId && act(async () => {
    const body = await runCommand<{ sandbox: Review }>({ path: `/api/v1/workspaces/${workspaceId}/sandboxes`, method: 'POST', body: {} });
    setSandboxId(body.sandbox.id);
  }, 'Sandbox opened');

  const freezeManifest = async () => {
    if (!shownReview || !base) return;
    setBusy(true);
    try {
      const ready = plan ? plan.readyStepIds : activeSteps.map(s => s.id);
      const next = await runCommand({ path: `${base}/manifests`, method: 'POST', body: ready.length ? { stepIds: ready } : {}, parse: parseManifest });
      setManifest(next); setManifests(list => [next, ...list.filter(row => row.id !== next.id)]);
      toast.success(t('Selection frozen'));
    } catch (err) { toast.error(message(err)); }
    finally { setBusy(false); }
  };

  const runManifestApproval = async (groupId: string, confirmRechecked?: string[]) => {
    if (!manifest || !base) return;
    setBusy(true);
    try {
      const body = await runCommand({ path: `${base}/manifests/${encodeURIComponent(manifest.id)}/groups/${encodeURIComponent(groupId)}/approve`, method: 'POST', body: confirmRechecked?.length ? { confirmRechecked } : {}, parse: parseManifestApprove });
      const next = body.manifest;
      setManifest(next); setManifests(list => list.map(row => row.id === next.id ? next : row));
      if (body.receipt.status === 'accepted') toast.success(t('Group accepted'));
      else if (body.receipt.status === 'uncertain') toast.error(body.receipt.note);
      else toast.warning(body.receipt.note || body.receipt.reason || t('Group paused'));
    } catch (err) { toast.error(message(err)); }
    finally { setBusy(false); }
  };

  const saveEdit = async (stepId: string, input: unknown) => {
    if (!shownReview) return;
    setBusy(true);
    try {
      const next = await runCommand({ path: `${base}/steps/${stepId}`, method: 'PUT', body: { input, revision: shownReview.revision }, parse: parseReview });
      if (next.outcome === 'review-changed') {
        setReview(next); refreshList();
        throw new Error(t('The books changed since review. Review the changes, then try again.'));
      }
      setReview(next); refreshList(); setEditing(null); setEditorDirty(false); toast.success(t('Changes saved to the draft'));
    } catch (err) {
      throw new Error(message(err), { cause: err });
    } finally { setBusy(false); }
  };

  const moveStep = (stepId: string, direction: -1 | 1) => {
    if (!shownReview || !plan && !activeSteps.length) return;
    const order = activeSteps.map(step => step.id);
    const index = order.indexOf(stepId);
    const target = index + direction;
    if (index < 0 || target < 0 || target >= order.length) return;
    [order[index], order[target]] = [order[target], order[index]];
    void act(() => runCommand({ path: `${base}/steps/order`, method: 'PUT', parse: parseReview, body: { revision: shownReview.revision, stepIds: order } }));
  };

  /** True when the draft took the change; otherwise the choices stay on screen. */
  const applyBulk = async (patch: ReviewBulkPatch) => {
    let saved = false;
    if (shownReview) await act(async () => {
      const next = await runCommand({ path: `${base}/steps/edit-many`, method: 'POST', parse: parseReview,
        body: { revision: shownReview.revision, stepIds: bulkEligible.map(step => step.id), patch } });
      saved = next.outcome !== 'review-changed';
      return next;
    }, 'Changes saved to the draft');
    return saved;
  };

  const shownBooks = books && books.revision === revision ? books : null;
  const current = open?.find(s => s.id === sandboxId);
  const toggle = (id: string, on: boolean) => setSelected(prev => { const next = new Set(prev); if (on) next.add(id); else next.delete(id); return next; });
  const categories = plan?.categories ?? {
    ready: steps.filter(s => s.state === 'pending').map(s => s.id),
    needsInput: [],
    duplicates: [],
    separateConfirmation: [],
    completed: steps.filter(s => s.state === 'accepted' || s.state === 'rejected' || s.state === 'undone').map(s => s.id),
    needsRecheck: steps.filter(s => s.state === 'needs-recheck').map(s => s.id),
    failed: steps.filter(s => s.state === 'failed').map(s => s.id),
  };
  const byId = new Map(steps.map(step => [step.id, step]));
  const editingStep = editing ? byId.get(editing) : undefined;
  const editorKind = editingStep ? editableKind(editingStep.command, editingStep.input) : null;
  // a step without an editor has nothing to save, so looking at it holds nothing up
  const approvalBlocked = busy || editorDirty || editorKind !== null;
  const idsOf = (ids: string[]) => ids.map(id => byId.get(id)).filter((step): step is Step => step !== undefined);
  const readyCount = plan ? plan.readyStepIds.length : activeSteps.length;
  const readyAmounts = plan?.amounts ?? [];
  const readyAmountText = amountText(readyAmounts, 'acceptedCents', currency, t);
  const selectedSteps = idsOf([...selected]);
  const bulkEligible = selectedSteps.filter(step => editableKind(step.command) === 'bill' && step.state !== 'accepted' && step.state !== 'rejected' && step.state !== 'undone');
  const bulkExcluded = selectedSteps.filter(step => !bulkEligible.includes(step));
  const statusOf = (step: Step) => {
    const entry = plan?.skipped.find(row => row.stepId === step.id);
    return entry ? reasonText(t, entry) : null;
  };
  const categoryOf = (stepId: string): keyof ReviewPlan['categories'] | null => {
    for (const key of Object.keys(categories) as Array<keyof ReviewPlan['categories']>) if (categories[key].includes(stepId)) return key;
    return null;
  };
  const searchText = (id: string) => {
    const step = byId.get(id);
    if (!step) return '';
    return [`${step.position}.`, step.preview.title, ...step.preview.lines, ...(step.preview.accounts ?? []).map(line => line.accountName || line.accountId),
      step.command, sourceReferenceOf(step), propertyOf(step, projects), step.failureReason, statusOf(step)].filter(Boolean).join(' ');
  };
  const filter = useStepFilter(categories, searchText, sandboxId);
  const onPage = new Set(filter.shown);
  const shownOf = (ids: string[]) => idsOf(ids.filter(id => onPage.has(id)));
  const conflicts = shownOf([...categories.needsRecheck, ...categories.failed]);
  const receipt = shownReview?.receipt ?? null;
  const sources = [...new Set((shownReview?.steps ?? []).map(step => step.preview.submittedApp || 'Flo'))];

  const renderStep = (step: Step) => {
    const ids = { title: `sandbox-step-${step.id}-title`, meta: `sandbox-step-${step.id}-meta`, state: `sandbox-step-${step.id}-state` };
    const category = categoryOf(step.id);
    const acceptable = plan ? (category === 'ready' || category === 'needsRecheck' || category === 'separateConfirmation') : (step.state === 'pending' || step.state === 'needs-recheck');
    const reason = statusOf(step);
    const sourceRef = sourceReferenceOf(step);
    const project = propertyOf(step, projects);
    const isActive = step.state !== 'accepted' && step.state !== 'rejected' && step.state !== 'undone';
    const activeIndex = activeSteps.findIndex(row => row.id === step.id);
    const projectLabel = project === null ? null : project === '' ? t('Choose {name}', { name: projectDimensionName }) : project;
    const derivedLabel: AssistantString | null = plan && category === 'needsInput' ? 'Needs your input'
      : plan && category === 'duplicates' ? 'Duplicates'
        : plan && category === 'separateConfirmation' ? 'Separate confirmation' : isActive && step.preview.closedMonth ? 'Closed month: you decide' : null;
    return (
      <li key={step.id} className="py-3 flex flex-wrap gap-3" data-testid="sandbox-step" aria-labelledby={ids.title} aria-describedby={`${ids.meta} ${ids.state}`}>
        <div className="pt-0.5">
          {isActive ? (
            <input type="checkbox" className="accent-[var(--brass)]" aria-label={t('Select {title}', { title: step.preview.title })} checked={selected.has(step.id)} onChange={e => toggle(step.id, e.target.checked)} disabled={approvalBlocked} />
          ) : <span className="inline-block w-3.5" />}
        </div>
        <div className="flex-1 min-w-0 space-y-1">
          <div className="flex flex-wrap items-baseline gap-x-2">
            <span className="text-xs text-[var(--muted)]">{step.position}.</span>
            <span id={ids.title} className="font-medium text-[var(--text)]">{step.preview.title}</span>
            <span id={ids.meta} className="text-xs text-[var(--muted)]">{step.command}{step.preview.effectiveDate ? ` · ${assistantDate(step.preview.effectiveDate, language)}` : ''}{step.preview.provisionalNumber ? ` · ${t('provisional {number}', { number: step.preview.provisionalNumber })}` : ''}</span>
            <span id={ids.state} className="text-xs font-semibold text-[var(--text)]">{t(derivedLabel ?? STATE_LABEL[step.state])}</span>
          </div>
          {plan && (
            <p className="text-xs text-[var(--muted)] flex flex-wrap gap-x-3">
              {projectLabel !== null && <span>{projectDimensionName}: {projectLabel}</span>}
              {step.preview.submittedApp && <span>{t('Sent by the connected app')}: <bdi>{step.preview.submittedApp}</bdi></span>}
              {sourceRef && <span>{t('Source reference')}: <bdi>{sourceRef}</bdi></span>}
              {reason && step.state !== 'needs-recheck' && step.state !== 'failed' && <span>{reason}</span>}
            </p>
          )}
          {step.preview.lines.length > 0 && <ul className="text-sm text-[var(--text)] list-disc ps-5">{step.preview.lines.map(line => <li key={line}>{line}</li>)}</ul>}
          {plan && isActive && <p className="text-xs text-[var(--muted)]">{t('Before: no record in the books')} · {t('After: {title}', { title: step.preview.title })}</p>}
          {step.preview.accounts && step.preview.accounts.length > 0 && (
            <ul className="text-xs text-[var(--muted)] grid sm:grid-cols-2 gap-x-4">
              {step.preview.accounts.map(line => <li key={`${line.accountId}:${line.amountCents}:${line.description ?? ''}`} className="flex justify-between gap-2"><bdi>{line.accountName || line.accountId}</bdi><span className="tabular-nums"><bdi>{formatCurrency(line.amountCents, currency)}</bdi></span></li>)}
            </ul>
          )}
          {step.failureReason && <p className="text-xs text-[var(--neg)]"><AlertTriangle className="inline w-3.5 h-3.5 me-1" aria-hidden="true" />{step.failureReason}</p>}
          {reason && (step.state === 'needs-recheck' || step.state === 'failed') && <p className="text-xs text-[var(--warn)]">{reason}</p>}
        </div>
        <div className="flex flex-wrap gap-1 items-start justify-end">
          <button type="button" className={button} aria-haspopup="dialog" aria-describedby={ids.title} onClick={() => { rememberFocus(); setPreviewing(step); }}>{t('Preview')}</button>
          {acceptable && <button type="button" className={button} aria-describedby={ids.title} disabled={approvalBlocked} onClick={() => void accept([step.id])}>{t('Accept')}</button>}
          {isActive && <button type="button" className={button} aria-label={t('Edit {title}', { title: step.preview.title })} aria-describedby={ids.title} disabled={approvalBlocked} onClick={() => { setEditing(step.id); setEditorDirty(false); }}><Pencil className="inline w-3.5 h-3.5 me-1" aria-hidden="true" />{t('Edit')}</button>}
          {step.state !== 'accepted' && step.state !== 'rejected' && step.state !== 'undone' && <button type="button" className={button} aria-describedby={ids.title} disabled={approvalBlocked} onClick={() => void reject([step.id])}>{t('Remove')}</button>}
          {isActive && plan && (
            <>
              <button type="button" className="btn-icon btn-tonal" aria-label={t('Move {title} up', { title: step.preview.title })} title={t('Move up')} disabled={approvalBlocked || activeIndex <= 0} onClick={() => moveStep(step.id, -1)}><ArrowUp className="w-4 h-4" aria-hidden="true" /></button>
              <button type="button" className="btn-icon btn-tonal" aria-label={t('Move {title} down', { title: step.preview.title })} title={t('Move down')} disabled={approvalBlocked || activeIndex < 0 || activeIndex >= activeSteps.length - 1} onClick={() => moveStep(step.id, 1)}><ArrowDown className="w-4 h-4" aria-hidden="true" /></button>
            </>
          )}
          {step.state === 'accepted' && step.inverse && <button type="button" className={button} aria-describedby={ids.title} disabled={approvalBlocked} onClick={() => void undo(step.id)}><RotateCcw className="inline w-3.5 h-3.5 me-1" aria-hidden="true" />{t('Undo')}</button>}
        </div>
      </li>
    );
  };

  const section = (title: AssistantString, rows: Step[], extra?: React.ReactNode) => {
    if (rows.length === 0) return null;
    return (
      <section className="space-y-2" aria-label={t(title)}>
        <h4 className={sectionTitleClass}>{t(title)}</h4>
        {extra}
        <ol className="divide-y divide-[var(--line)]">{rows.map(renderStep)}</ol>
      </section>
    );
  };

  return (
    <section aria-labelledby="sandbox-review-title" className="space-y-4 break-words">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h1 id="sandbox-review-title" className="text-2xl font-bold tracking-tight text-[var(--text)] flex items-center gap-2"><FlaskConical className="w-6 h-6" aria-hidden="true" /> {t('Assistant drafts')}</h1>
          <p className="text-sm text-[var(--muted)]">{t('What the assistant proposed is kept apart from your books until you accept it. Each step is listed as it would be recorded; the books below are shown with the draft applied.')}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {open && open.length > 1 && (
            <>
              <label className="sr-only" htmlFor="sandbox-pick">{t('Sandbox')}</label>
              <select id="sandbox-pick" className="input-field px-2 py-1.5 text-sm" value={sandboxId} onChange={e => setSandboxId(e.target.value)}>
                {open.map(s => <option key={s.id} value={s.id}>{s.app ? t('{app} · {count} pending', { app: s.app, count: s.pendingSteps }) : t('{opened} · {count} pending · {id}', { opened: when(s.createdAt), count: s.pendingSteps, id: s.id })}</option>)}
              </select>
            </>
          )}
          <button type="button" className={button} onClick={refresh} disabled={!base || busy}><RefreshCw className="inline w-3.5 h-3.5 me-1" aria-hidden="true" />{t('Recheck')}</button>
          <button type="button" className={button} onClick={() => void openNew()} disabled={busy || (open ?? []).filter(s => !s.app).length >= 3}>{t('Open a sandbox')}</button>
        </div>
      </div>
      {!workspaceId && <p className="text-sm text-[var(--muted)]">{t("Sign in to a workspace to see the assistant's drafts.")}</p>}
      {error && <p role="alert" className="text-sm text-[var(--neg)]">{error}</p>}
      {gone && <p role="status" className="text-sm text-[var(--text)]">{t('The draft you asked for is closed or has expired.')}</p>}
      {open && open.length === 0 && !error && <p className="text-sm text-[var(--muted)]">{t('No open draft. The assistant opens one when it proposes work, or open one yourself.')}</p>}
      {current && <p className="text-xs text-[var(--muted)]">{t('This draft expires {when}. Unaccepted steps are deleted then.', { when: when(current.expiresAt) })}</p>}
      {shownReview?.context && (
        <dl className="rounded-xl border border-[var(--line)] bg-[var(--surface)] p-3 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-x-4 gap-y-1 text-xs" aria-label={t('Review summary')}>
          {shownReview.context.workspaceName && <div><dt className="text-[var(--muted)]">{t('Company')}</dt><dd className="font-medium text-[var(--text)]">{shownReview.context.workspaceName}</dd></div>}
          <div><dt className="text-[var(--muted)]">{t('Currency')}</dt><dd className="font-medium text-[var(--text)]">{shownReview.context.currency}</dd></div>
          {shownReview.context.submittedBy && <div><dt className="text-[var(--muted)]">{t('Submitted by')}</dt><dd className="font-medium text-[var(--text)]"><bdi>{shownReview.context.submittedBy}</bdi></dd></div>}
          {sources.length > 0 && <div><dt className="text-[var(--muted)]">{t('Source')}</dt><dd className="font-medium text-[var(--text)]"><bdi>{sources.join(', ')}</bdi></dd></div>}
          <div><dt className="text-[var(--muted)]">{t('Last refreshed')}</dt><dd className="font-medium text-[var(--text)]">{when(shownReview.context.freshAt)}</dd></div>
        </dl>
      )}

      {shownReview && (
        <SandboxManifestPanel
          manifest={manifest}
          manifests={manifests}
          busy={approvalBlocked}
          canFreeze={readyCount > 0}
          onSelect={id => setManifest(manifests.find(row => row.id === id) ?? null)}
          onFreeze={() => void freezeManifest()}
          onApprove={(groupId, confirmRechecked) => void runManifestApproval(groupId, confirmRechecked)}
        />
      )}
      {shownReview && (
        <>
          <div className="rounded-xl border border-[var(--line)] bg-[var(--surface)] p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="font-semibold text-[var(--text)]">{t('Steps')}</h3>
              <div className="flex flex-wrap gap-2">
                <button type="button" className={primary} aria-label={t('Accept all ready steps')} disabled={approvalBlocked || readyCount === 0} onClick={() => void accept()}>
                  <Check className="inline w-4 h-4 me-1" aria-hidden="true" />
                  {plan ? t('Accept all {count} ready · {amount}', { count: readyCount, amount: readyAmountText }) : t('Accept all ready steps')}
                </button>
                <button type="button" className={button} aria-label={t('Accept selected ({count})', { count: acceptIds.length })} disabled={approvalBlocked || acceptIds.length === 0 || (plan !== null && (!selectionPlan || selectionPlan.stepCount === 0))} onClick={() => void accept(acceptIds)}>{t('Accept selected ({count})', { count: acceptIds.length })}</button>
                <button type="button" className={button} disabled={approvalBlocked || selected.size === 0} onClick={() => void reject([...selected])}>{t('Remove selected')}</button>
                <button type="button" className={button} disabled={approvalBlocked || activeSteps.length === 0} onClick={() => { if (window.confirm(t('Reject the whole draft? Nothing is recorded.'))) void reject(); }}><X className="inline w-3.5 h-3.5 me-1" aria-hidden="true" />{t('Reject draft')}</button>
              </div>
            </div>
            {editorKind !== null && <p role="status" className="text-xs text-[var(--warn)]">{t('Unsaved changes — save or cancel before approving.')}</p>}
            {plan && (
              <div className="rounded-lg border border-[var(--line)] bg-[var(--panel)] p-3 space-y-2">
                <h3 className="text-sm font-semibold text-[var(--text)]">{t('Review summary')}</h3>
                <p className="text-xs text-[var(--muted)] flex flex-wrap gap-x-3">
                  <span>{t('Ready')}: {plan.categories.ready.length}</span>
                  <span>{t('Needs your input')}: {plan.categories.needsInput.length}</span>
                  <span>{t('Duplicates')}: {plan.categories.duplicates.length}</span>
                  <span>{t('Separate confirmation')}: {plan.categories.separateConfirmation.length}</span>
                  <span>{t('Completed')}: {plan.categories.completed.length}</span>
                </p>
                {plan.amounts.length > 0 && (
                  <dl className="grid grid-cols-1 sm:grid-cols-3 gap-x-4 gap-y-1 text-sm">
                    <div><dt className="text-xs text-[var(--muted)]">{t('Payable')}</dt><dd className="font-semibold tabular-nums"><bdi>{amountText(plan.amounts, 'payableCents', currency, t)}</bdi></dd></div>
                    <div><dt className="text-xs text-[var(--muted)]">{t('Paid')}</dt><dd className="font-semibold tabular-nums"><bdi>{amountText(plan.amounts, 'paidCents', currency, t)}</bdi></dd></div>
                    <div><dt className="text-xs text-[var(--muted)]">{t('Cash effect')}</dt><dd className="font-semibold tabular-nums"><bdi>{amountText(plan.amounts, 'cashCents', currency, t)}</bdi></dd></div>
                  </dl>
                )}
                <p className="text-xs text-[var(--muted)]">{t('Amounts are from the proposed steps, not totals from the posted ledger.')}</p>
                {plan.amounts.some(row => row.unestablishedStepIds.length > 0) && (
                  <p className="text-xs text-[var(--warn)]">{t('Unavailable from these steps')}: {notEstablishedSteps(plan.amounts, byId)}</p>
                )}
                {plan.skipped.length > 0 && (
                  <ul className="text-xs text-[var(--muted)] space-y-1">
                    {plan.skipped.map(entry => {
                      const row = byId.get(entry.stepId);
                      return row ? <li key={entry.stepId}>{row.position}. {row.preview.title} — {reasonText(t, entry)}</li> : null;
                    })}
                  </ul>
                )}
              </div>
            )}
            {selectionError && <p role="alert" className="text-xs text-[var(--neg)]">{selectionError}</p>}
            {selectionPlan && acceptIds.length > 0 && (
              <p className="text-xs text-[var(--text)]">
                {t('Accept selected {count} · {amount} · includes {prerequisites} prerequisites · {records} records, {steps} internal steps', {
                  count: selectionPlan.stepCount,
                  amount: amountText(selectionPlan.amounts, 'acceptedCents', currency, t),
                  prerequisites: selectionPlan.prerequisiteIds.length,
                  records: selectionPlan.recordCount,
                  steps: Math.max(0, selectionPlan.stepCount - selectionPlan.recordCount),
                })}
              </p>
            )}
            {selected.size > acceptIds.length && <p className="text-xs text-[var(--muted)]">{t('{count} selected cannot be accepted from here yet: they can only be changed or removed.', { count: selected.size - acceptIds.length })}</p>}
            {plan && bulkEligible.length > 0 && (
              <SandboxBulkEdit eligible={bulkEligible} excluded={bulkExcluded} projects={projects} projectName={projectDimensionName} accounts={accounts} disabled={approvalBlocked} onApply={applyBulk} />
            )}
            <p className="text-xs text-[var(--muted)]">{t('Accepting a step also accepts the earlier steps it depends on. A step the books moved under since review must be opened and confirmed first.')}</p>
            {editingStep && (
              <div className="w-full" data-testid="sandbox-editor">
                <SandboxStepEditor
                  key={editingStep.id}
                  step={editingStep}
                  steps={steps}
                  currency={currency}
                  projects={projects}
                  dimensionLabel={projectDimensionName}
                  accounts={editorKind === 'journal' ? allAccounts : accounts}
                  busy={busy}
                  onDirtyChange={setEditorDirty}
                  onSave={input => saveEdit(editingStep.id, input)}
                  onCancel={() => { setEditing(null); setEditorDirty(false); refresh(); }}
                  onRemove={() => { setEditing(null); void reject([editingStep.id]); }}
                />
              </div>
            )}
            {(activeSteps.length >= FILTER_FROM || filter.text !== '' || filter.category !== '') && <StepFilterBar filter={filter} steps={steps} selected={selected} disabled={approvalBlocked} onSelect={ids => setSelected(new Set(ids))} />}
            {steps.length > 0 && filter.matching.length === 0 && <p className="text-sm text-[var(--muted)]">{t('No step matches. Change the search or show all steps.')}</p>}
            {steps.length === 0 ? <p className="text-sm text-[var(--muted)]">{t('The draft is empty.')}</p> : plan ? (
              <div className="space-y-4">
                {section('Ready', shownOf(categories.ready))}
                {section('Needs your input', shownOf(categories.needsInput))}
                {conflicts.length > 0 && (
                  <section className="space-y-2 rounded-lg border border-[var(--warn-line)] bg-[var(--surface)] p-3" aria-labelledby="sandbox-conflicts-title">
                    <h4 id="sandbox-conflicts-title" className="text-sm font-semibold text-[var(--warn)]">{t('Changed since review')}</h4>
                    <p className="text-xs text-[var(--muted)]">{t("The books moved under these steps, or the step could not be rebuilt on today's books. Each was re-run on the current books; accept it only after reading it again.")}</p>
                    <ul className="text-sm space-y-1">
                      {conflicts.map(step => <li key={`conflict-${step.id}`}><span className="font-medium text-[var(--text)]">{step.position}. {step.preview.title}</span>{step.failureReason ? <span className="text-[var(--muted)]"> — {step.failureReason}</span> : <span className="text-[var(--muted)]"> — {t('rebuilt; the figures above are the current ones')}</span>}</li>)}
                    </ul>
                    <ol className="divide-y divide-[var(--line)]">{conflicts.map(renderStep)}</ol>
                  </section>
                )}
                {section('Duplicates', shownOf(categories.duplicates))}
                {section('Separate confirmation', shownOf(categories.separateConfirmation))}
                {section('Completed', shownOf(categories.completed))}
              </div>
            ) : (
              <div className="space-y-4">
                {conflicts.length > 0 && (
                  <div className="rounded-lg border border-[var(--warn-line)] bg-[var(--surface)] p-3 space-y-2" aria-labelledby="sandbox-conflicts-title">
                    <h4 id="sandbox-conflicts-title" className="text-sm font-semibold text-[var(--warn)]">{t('Changed since review')}</h4>
                    <p className="text-xs text-[var(--muted)]">{t("The books moved under these steps, or the step could not be rebuilt on today's books. Each was re-run on the current books; accept it only after reading it again.")}</p>
                    <ul className="text-sm space-y-1">
                      {conflicts.map(step => <li key={`conflict-${step.id}`}><span className="font-medium text-[var(--text)]">{step.position}. {step.preview.title}</span>{step.failureReason ? <span className="text-[var(--muted)]"> — {step.failureReason}</span> : <span className="text-[var(--muted)]"> — {t('rebuilt; the figures above are the current ones')}</span>}</li>)}
                    </ul>
                  </div>
                )}
                <ol className="divide-y divide-[var(--line)]">{steps.filter(step => onPage.has(step.id)).map(renderStep)}</ol>
              </div>
            )}
            <StepPager filter={filter} />
          </div>

          {receipt && (
            <div className="rounded-xl border border-[var(--line)] bg-[var(--surface)] p-4 space-y-2" aria-label={t('Receipt')}>
              <h3 className={sectionTitleClass}>{t('Receipt')}</h3>
              <p className="text-xs text-[var(--muted)]">{t('Decided {when}', { when: when(receipt.decidedAt) })}</p>
              {receipt.empty ? <p className="text-sm text-[var(--muted)]">{t('No eligible step was ready to accept.')}</p> : (
                <>
                  <dl className="grid grid-cols-1 sm:grid-cols-3 gap-x-4 gap-y-1 text-sm">
                    <div><dt className="text-xs text-[var(--muted)]">{t('Accepted records')}</dt><dd className="font-semibold tabular-nums">{receipt.acceptedRecords}</dd></div>
                    <div><dt className="text-xs text-[var(--muted)]">{t('Internal steps')}</dt><dd className="font-semibold tabular-nums">{Math.max(0, receipt.acceptedSteps - receipt.acceptedRecords)}</dd></div>
                    <div><dt className="text-xs text-[var(--muted)]">{t('Payable')}</dt><dd className="font-semibold tabular-nums"><bdi>{amountText(receipt.amounts, 'payableCents', currency, t)}</bdi></dd></div>
                    <div><dt className="text-xs text-[var(--muted)]">{t('Paid')}</dt><dd className="font-semibold tabular-nums"><bdi>{amountText(receipt.amounts, 'paidCents', currency, t)}</bdi></dd></div>
                    <div><dt className="text-xs text-[var(--muted)]">{t('Cash effect')}</dt><dd className="font-semibold tabular-nums"><bdi>{amountText(receipt.amounts, 'cashCents', currency, t)}</bdi></dd></div>
                  </dl>
                  {receipt.amounts.some(row => row.unestablishedStepIds.length > 0) && (
                    <p className="text-xs text-[var(--warn)]">{t('Unavailable from these steps')}: {notEstablishedSteps(receipt.amounts, byId)}</p>
                  )}
                  <ul className="text-sm text-[var(--text)] list-disc ps-5">
                    {receipt.outcomes.map((title, position) => {
                      const acceptedId = receipt.accepted[position];
                      return <li key={acceptedId ?? `${title}-${position}`}>{title}</li>;
                    })}
                  </ul>
                  <p className="text-xs text-[var(--muted)]">
                    {receipt.accepted.map(id => {
                      const step = byId.get(id);
                      const record = step?.preview.entityId || Object.values(step?.preview.allocatedIds ?? {}).find(value => value !== id);
                      return record ? `${t('Record {id}', { id: record })}` : '';
                    }).filter(Boolean).join(' · ')}
                  </p>
                  <p className="text-xs text-[var(--muted)]">{t('Delivery state')}: {t(receipt.delivery === 'none' ? 'No external delivery' : receipt.delivery === 'pending' ? 'Delivery pending; check notifications' : 'Delivery state not available')}</p>
                  <p className="text-xs text-[var(--muted)]">{t('Amounts are calculated from the accepted steps\' postings, not totals from the posted ledger.')}</p>
                </>
              )}
              {receipt.skipped.length > 0 && (
                <div>
                  <h4 className="text-xs font-semibold text-[var(--text)]">{t('Skipped')}</h4>
                  <ul className="text-xs text-[var(--muted)] space-y-1">
                    {receipt.skipped.map(entry => {
                      const row = byId.get(entry.stepId);
                      return <li key={entry.stepId}>{row ? `${row.position}. ${row.preview.title} — ` : ''}{reasonText(t, entry)}</li>;
                    })}
                  </ul>
                </div>
              )}
            </div>
          )}

          <div className="rounded-xl border border-[var(--line)] bg-[var(--surface)] p-4 space-y-3">
            <h3 className="font-semibold text-[var(--text)]">{t('The books with this applied')}</h3>
            <p className="text-xs text-[var(--muted)]">{t("The trial balance as of today, calculated by the same report as the Reports tab, with the draft's steps included. Nothing here is recorded until you accept.")}</p>
            {!shownBooks ? <p className="text-sm text-[var(--muted)]">{t('Calculating…')}</p>
              : shownBooks.error ? <p role="alert" className="text-sm text-[var(--neg)]">{shownBooks.error}</p>
                : (
                  <RowTable<BalanceRow>
                    caption={t('Trial balance with the draft applied')}
                    rows={shownBooks.data?.accounts || []}
                    rowKey={row => row.id}
                    tableClassName="w-full text-sm"
                    rowClassName="border-t border-[var(--line)]"
                    columns={[
                      { header: t('Account'), cell: row => <bdi>{[row.code, row.name].filter(Boolean).join(' ')}</bdi> },
                      { header: t('Debit'), align: 'right', cell: row => formatCurrency(row.debit, currency) },
                      { header: t('Credit'), align: 'right', cell: row => formatCurrency(row.credit, currency) },
                    ]}
                    footer={shownBooks.data && (
                      <tr className="border-t border-[var(--line)] font-semibold">
                        <td className="py-1">{shownBooks.data.isBalanced ? t('Total') : t('Total (out of balance)')}</td>
                        <td className="py-1 text-end tabular-nums">{formatCurrency(shownBooks.data.totalDebit, currency)}</td>
                        <td className="py-1 text-end tabular-nums">{formatCurrency(shownBooks.data.totalCredit, currency)}</td>
                      </tr>
                    )}
                  />
                )}
          </div>
        </>
      )}

      {previewing && !confirming && <StepPreviewDialog step={previewing} currency={currency} language={language} onClose={closeDialog} />}
      {confirming && <HighRiskDialog preview={confirming.preview} busy={busy} onKeep={closeDialog} onApply={() => void accept([confirming.stepId], confirming.stepId)} />}
    </section>
  );
}

/** A-285: one step as it would be recorded; useDialog keeps Tab inside, closes on Escape and gives focus back. */
function StepPreviewDialog({ step, currency, language, onClose }: { step: Step; currency: string; language: ReturnType<typeof useUiLanguage>; onClose: () => void }) {
  const t = useAssistantText();
  const { dialogProps, titleId } = useDialog(onClose);
  return (
    <div {...dialogProps} className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <div className="max-w-lg w-full max-h-[85vh] overflow-y-auto rounded-xl border border-[var(--line)] bg-[var(--surface)] p-5 space-y-3">
        <h3 id={titleId} className="font-semibold text-[var(--text)]">{step.position}. {step.preview.title}</h3>
        <p className="text-xs text-[var(--muted)]">{step.command}{step.preview.effectiveDate ? ` · ${assistantDate(step.preview.effectiveDate, language)}` : ''} · {t(STATE_LABEL[step.state])}</p>
        {step.preview.lines.length > 0 && <ul className="text-sm text-[var(--text)] list-disc ps-5">{step.preview.lines.map(line => <li key={line}>{line}</li>)}</ul>}
        {step.preview.accounts && step.preview.accounts.length > 0 && (
          <ul className="text-sm text-[var(--text)] space-y-1">
            {step.preview.accounts.map(line => <li key={`${line.accountId}:${line.amountCents}:${line.description ?? ''}`} className="flex justify-between gap-2"><bdi>{line.accountName || line.accountId}</bdi><span className="tabular-nums">{formatCurrency(line.amountCents, currency)}</span></li>)}
          </ul>
        )}
        {step.failureReason && <p className="text-xs text-[var(--neg)]">{step.failureReason}</p>}
        <div className="flex justify-end">
          <button type="button" className={button} onClick={onClose}>{t('Close')}</button>
        </div>
      </div>
    </div>
  );
}

/** The second question for a high-risk step (SANDBOX_HIGH_RISK_CONFIRM); focus starts on "Keep in the draft". */
function HighRiskDialog({ preview, busy, onKeep, onApply }: { preview: StepPreview; busy: boolean; onKeep: () => void; onApply: () => void }) {
  const t = useAssistantText();
  const { dialogProps, titleId } = useDialog(onKeep);
  return (
    <div {...dialogProps} role="alertdialog" aria-describedby="sandbox-confirm-body" className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <div className="max-w-lg w-full max-h-[85vh] overflow-y-auto rounded-xl border border-[var(--line)] bg-[var(--surface)] p-5 space-y-3">
        <h3 id={titleId} className="font-semibold text-[var(--text)] flex items-center gap-2"><AlertTriangle className="w-4 h-4 text-[var(--warn)]" aria-hidden="true" />{t('This step is high-risk')}</h3>
        <div id="sandbox-confirm-body" className="text-sm text-[var(--text)] space-y-1">
          <p className="font-medium">{preview.title}</p>
          <ul className="list-disc ps-5">{preview.lines.map(line => <li key={line}>{line}</li>)}</ul>
          <p className="text-[var(--muted)]">{t('It is applied on its own, and only after you confirm it here.')}</p>
        </div>
        <div className="flex justify-end gap-2">
          <button type="button" className={button} onClick={onKeep}>{t('Keep in the draft')}</button>
          <button type="button" className={primary} disabled={busy} onClick={onApply}>{t('Apply this step')}</button>
        </div>
      </div>
    </div>
  );
}

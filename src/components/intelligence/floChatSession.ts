import { useSyncExternalStore } from 'react';
import { useAuthStore } from '../../stores/useAuthStore';
import type { ChatMessage } from './AssistantMessage';
import { workspaceRole } from '../../areas/platform/domain/workspaceMembership';

export interface FloSandbox { id: string; createdAt: string; expiresAt: string; pendingSteps: number; app?: string }
export interface FloChatSummary { id: string; title: string; createdAt: string; updatedAt: string }
interface ChatState {
  sandboxes: FloSandbox[] | null;
  sandboxId: string;
  messages: ChatMessage[];
  question: string;
  busy: boolean;
  draftBusy: boolean;
  error: string;
  listTick: number;
  draftTick: number;
  chats: FloChatSummary[] | null;
  chatsLoading: boolean;
  chatSearch: string;
  activeChatId: string;
  keepChats: boolean;
  chatsTick: number;
}
const initial = (): ChatState => ({ sandboxes: null, sandboxId: '', messages: [], question: '', busy: false, draftBusy: false, error: '', listTick: 0, draftTick: 0, chats: null, chatsLoading: false, chatSearch: '', activeChatId: '', keepChats: true, chatsTick: 0 });
type Change<T> = T | ((previous: T) => T);

/** In-memory only, shared by both presentations in this tab. Never persist chat or page text. */
export class FloChatSession {
  private state = initial();
  private listeners = new Set<() => void>();
  private sequence = 0;
  private listVersion = 0;
  active = true;
  constructor(readonly key: string) {}
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  getSnapshot = () => this.state;
  set<K extends keyof ChatState>(key: K, value: Change<ChatState[K]>) {
    if (!this.active) return;
    const next = typeof value === 'function' ? (value as (v: ChatState[K]) => ChatState[K])(this.state[key]) : value;
    this.state = { ...this.state, [key]: next };
    this.listeners.forEach(listener => listener());
  }
  begin(): boolean {
    if (!this.active || this.state.busy || this.state.draftBusy) return false;
    this.set('busy', true);
    return true;
  }
  beginDraft(): boolean {
    if (!this.active || this.state.busy || this.state.draftBusy) return false;
    this.set('draftBusy', true);
    return true;
  }
  nextId() { return this.sequence++; }
  nextListVersion() { return ++this.listVersion; }
  currentListVersion(version: number) { return this.active && version === this.listVersion; }
  resetChat() {
    if (!this.active) return;
    this.state = { ...this.state, messages: [], activeChatId: '', error: '' };
    this.listeners.forEach(listener => listener());
  }
  invalidate() { this.active = false; this.state = initial(); this.listeners.clear(); }
}

let current: FloChatSession | null = null;
export function floChatSession(key: string): FloChatSession {
  if (!current || current.key !== key || !current.active) {
    current?.invalidate();
    current = new FloChatSession(key);
  }
  return current;
}
// Draft permission changes must also discard a writer's conversation before a viewer can see it.
function canDraft(state: ReturnType<typeof useAuthStore.getState>): boolean {
  const workspace = state.workspaces.find(w => w.id === state.currentWorkspaceId);
  const user = state.user;
  if (!workspace || !user) return false;
  if (!workspaceRole(workspace, user.uid) || workspaceRole(workspace, user.uid) === 'viewer') return false;
  return ['owner', 'accountant', 'bookkeeper'].includes(workspaceRole(workspace, user.uid));
}
// Drop sensitive chat immediately on sign-out, person, workspace or permission change, even when neither UI is mounted.
useAuthStore.subscribe((state, previous) => {
  if (state.user?.uid !== previous.user?.uid || state.currentWorkspaceId !== previous.currentWorkspaceId || state.isGuest !== previous.isGuest || canDraft(state) !== canDraft(previous)) {
    current?.invalidate();
    current = null;
  }
});
export function useFloChatState(session: FloChatSession) {
  return useSyncExternalStore(session.subscribe, session.getSnapshot, session.getSnapshot);
}

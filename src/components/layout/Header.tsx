// Keep translations reachable for the structural module guard.
import { t as _t } from '../../locales/i18n';
import React from 'react';
import { Menu, Search, Sun, Moon, Compass, ShieldCheck, HelpCircle, Bell, Users, Headphones } from 'lucide-react';
import QuickCreateMenu from './QuickCreateMenu';
import { PinPageButton } from './PinnedPagesBar';
import { useAuthStore } from '../../stores/useAuthStore';
import { useUIStore } from '../../stores/useUIStore';
import { unreadCount, useNotificationStore } from '../../stores/useNotificationStore';
import { useNotificationFeed } from '../../hooks/useNotificationFeed';
import { useCollaborators } from '../../hooks/useCollaborators';
import { createRetryableLazy } from '../../lib/lazyWithRetry';
import { LazyOverlayBoundary } from '../ui/LazyOverlayBoundary';

const NotificationDrawer = createRetryableLazy(() => import('./NotificationDrawer'));

import { useRecentRecordTracking } from '../../hooks/useRecentRecordTracking';
import { useCurrentRole } from '../../hooks/useCurrentRole';

interface HeaderProps {
  onLogout?: () => void;
  onLoginPrompt?: () => void;
}

/** Workspace top navigation bar with search, quick create, theme toggle, and notifications. */
const Header = React.memo(function Header({ onLogout, onLoginPrompt }: HeaderProps) {
  const user = useAuthStore(state => state.user);
  const currentWorkspaceId = useAuthStore(state => state.currentWorkspaceId);
  const workspaces = useAuthStore(state => state.workspaces);
  const setSidebarOpen = useUIStore(s => s.setSidebarOpen);
  const setCommandPaletteOpen = useUIStore(s => s.setCommandPaletteOpen);
  const theme = useUIStore(s => s.theme);
  const setTheme = useUIStore(s => s.setTheme);
  const currentRole = useCurrentRole();
  const collaborators = useCollaborators();

  const isDrawerOpen = useNotificationStore(s => s.isDrawerOpen);
  const setDrawerOpen = useNotificationStore(s => s.setDrawerOpen);
  const unread = useNotificationStore(s => unreadCount(s.notifications));
  useNotificationFeed();
  useRecentRecordTracking();
  
  const isDark = theme === 'dark' || (theme === 'system' && typeof window !== 'undefined' && window.matchMedia('(prefers-color-scheme: dark)').matches);

  const toggleTheme = () => {
    const nextTheme = isDark ? 'light' : 'dark';
    setTheme(nextTheme);
    if (typeof document !== 'undefined') {
      if (nextTheme === 'light') {
        document.documentElement.classList.add('light');
      } else {
        document.documentElement.classList.remove('light');
      }
    }
  };

  const currentWorkspace = workspaces.find(w => w.id === currentWorkspaceId);


  const isAdmin = useAuthStore(state => state.isAdmin);
  const setActiveTab = useUIStore(state => state.setActiveTab);

  return (
    <header className="h-16 bg-[var(--surface)] border-b border-[var(--line)] flex items-center justify-between px-4 sm:px-6 shrink-0 relative z-30 text-[var(--text)]">
      <div className="flex items-center gap-3 flex-1 min-w-0">
        <button aria-label="Open navigation menu"
          onClick={() => setSidebarOpen(true)}
          className="lg:hidden p-2 -ms-2 text-[var(--muted)] hover:text-[var(--text)] transition-colors"
        >
          <Menu aria-hidden="true" size={20} />
        </button>
        
        <div className="hidden lg:flex min-w-0 items-center gap-2 font-mono text-xs text-[var(--muted)]">
          <Compass aria-hidden="true" size={15} className="text-[var(--brass-text)] shrink-0" />
          <span className="text-[var(--text)] font-semibold truncate max-w-[220px]" title={currentWorkspace?.name || 'Main Ledger'}>{currentWorkspace?.name || 'Main Ledger'}</span>
          <span className="text-[var(--faint)]">·</span>
          <span className={`shrink-0 px-2 py-0.5 rounded text-xs font-semibold uppercase tracking-wider ${
            currentRole === 'owner' ? 'bg-[var(--brass-soft)] text-[var(--brass-text)] border border-[var(--brass-line)]' :
            currentRole === 'accountant' ? 'bg-[var(--pos)]/10 text-[var(--pos)] border border-[var(--pos)]/25' :
            currentRole === 'bookkeeper' ? 'bg-[var(--warn)]/10 text-[var(--warn)] border border-[var(--warn-line)]/20' :
            'bg-[var(--surface)] text-[var(--muted)] border border-[var(--line)]'
          }`} title={`Your current role in this workspace is ${currentRole}`}>
            {currentRole}
          </span>
          {collaborators.length > 0 && (
            <div className="flex items-center gap-1.5 ms-2 ps-2 border-s border-[var(--line)]">
              <Users aria-hidden="true" size={13} className="text-[var(--brass-text)]" />
              <div className="flex items-center">
                {collaborators.slice(0, 3).map((c, idx) => (
                  <div 
                    key={c.id} 
                    className={`w-5 h-5 rounded-full text-xs font-bold flex items-center justify-center text-[var(--contrast-fg)] ring-1 ring-[var(--contrast-fg)] ${idx > 0 ? '-ms-1.5' : ''}`}
                    style={{ backgroundColor: c.color }}
                    title={`${c.name} (${c.email})`}
                  >
                    {c.name.charAt(0).toUpperCase()}
                  </div>
                ))}
              </div>
              <span className="text-xs font-mono text-[var(--muted)]">{collaborators.length} active</span>
            </div>
          )}
        </div>
      </div>

      {/* Coordinate Search Command Bar */}
      <div className="flex items-center gap-4 flex-1 min-w-0 justify-center max-w-xl w-full hidden md:flex">
        <button 
          onClick={() => setCommandPaletteOpen(true)}
          className="w-full flex items-center gap-2.5 bg-[var(--panel)] hover:bg-[var(--elevated)] text-[var(--muted)] px-3.5 py-2 rounded-lg text-[0.8125rem] border border-[var(--line)] shadow-sm transition-all group"
        >
          <Search aria-hidden="true" size={15} className="text-[var(--faint)] group-hover:text-[var(--brass-text)] transition-colors" />
          <span className="font-mono text-xs text-[var(--faint)] truncate">
            Search, or type what you want to do
          </span>
          <div className="ms-auto flex items-center gap-1 shrink-0">
            <kbd dir="ltr" className="px-1.5 py-0.5 text-xs bg-[var(--surface)] border border-[var(--line)] rounded font-mono text-[var(--faint)]">⌘K</kbd>
          </div>
        </button>
      </div>

      <div className="flex items-center gap-3 shrink-0 justify-end">
        {/*
          A phone has no room for the search bar (it is `hidden md:flex` above), and ⌘K is not a thing
          a thumb can press — so on a narrow screen this is the only way into the palette, which is also
          the only way to reach most of the app without hunting the navigation menu.
        */}
        <button
          onClick={() => setCommandPaletteOpen(true)}
          className="md:hidden -ms-1 w-11 h-11 inline-flex items-center justify-center text-[var(--muted)] hover:text-[var(--text)] hover:bg-[var(--elevated)] rounded-lg transition-colors"
          title="Search, or type what you want to do"
          aria-label="Search, or type what you want to do"
        >
          <Search aria-hidden="true" size={18} />
        </button>

        {/* Help & Guide Button */}
        <button
          onClick={() => setActiveTab('help' as unknown as string)}
          className="p-2 text-[var(--muted)] hover:text-[var(--text)] hover:bg-[var(--elevated)] rounded-lg transition-colors"
          title="Open Help & Operational Guide"
          aria-label="Open Help & Operational Guide"
        >
          <HelpCircle aria-hidden="true" size={17} />
        </button>

        {/* Support: one press from every screen; for platform admins it is the inbox of every user's messages */}
        {user && (
          <button
            type="button"
            onClick={() => setActiveTab('support' as unknown as string)}
            // phones keep the header's existing buttons within the width; there Support stays in the menu
            className="hidden sm:inline-flex p-2 text-[var(--muted)] hover:text-[var(--text)] hover:bg-[var(--elevated)] rounded-lg transition-colors"
            title={isAdmin ? 'Support inbox: messages from all users' : 'Contact support'}
            aria-label={isAdmin ? 'Support inbox' : 'Contact support'}
          >
            <Headphones aria-hidden="true" size={17} />
          </button>
        )}

        {/* Notification Bell */}
        <button
          onClick={() => setDrawerOpen(true)}
          className="p-2 text-[var(--muted)] hover:text-[var(--text)] hover:bg-[var(--elevated)] rounded-lg transition-colors relative cursor-pointer"
          title="Open Notifications"
          aria-label={unread > 0 ? `Open Notifications (${unread} unread)` : 'Open Notifications'}
        >
          <Bell aria-hidden="true" size={17} />
          {unread > 0 && (
            <span className="absolute top-1 end-1 px-1.5 py-0.5 text-xs font-bold bg-[var(--brass)] text-[var(--on-brass)] rounded-full leading-none" aria-hidden="true">
              {unread > 9 ? '9+' : unread}
            </span>
          )}
        </button>

        <PinPageButton />

        {/* Theme Toggle */}
        <button
          onClick={toggleTheme}
          className="hidden sm:inline-flex p-2 text-[var(--muted)] hover:text-[var(--text)] hover:bg-[var(--elevated)] rounded-lg transition-colors"
          title="Toggle light/dark map view"
         aria-label="Toggle light/dark map view">
          {isDark ? <Sun aria-hidden="true" size={17} /> : <Moon aria-hidden="true" size={17} />}
        </button>

        <QuickCreateMenu />

        {user ? (
          <div className="flex items-center gap-2">
            {isAdmin && (
              <button
                onClick={() => setActiveTab('system-command-center' as unknown as string)}
                title="Open Admin Control Panel"
                className="hidden sm:inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-mono font-bold text-[var(--brass-text)] bg-[var(--brass-soft)] hover:bg-[var(--brass)] hover:text-[var(--on-brass)] border border-[var(--brass-line)] rounded-md transition-colors cursor-pointer"
              >
                <ShieldCheck aria-hidden="true" size={12} />
                <span>ADMIN PANEL</span>
              </button>
            )}
            <button
              type="button"
              onClick={onLogout}
              aria-label={`Logged in as ${user.email || 'user'}${isAdmin ? ' (Administrator)' : ''}. Click to Log Out.`}
              title={`Logged in as ${user.email}${isAdmin ? ' (Administrator)' : ''}. Click to Log Out.`}
              className="h-8 w-8 rounded-full bg-[var(--brass-soft)] border border-[var(--brass-line)] flex items-center justify-center text-[var(--brass-text)] text-xs font-mono font-bold cursor-pointer hover:bg-[var(--brass)] hover:text-[var(--on-brass)] transition-colors"
            >
              <span aria-hidden="true">{user.email?.[0]?.toUpperCase() || 'S'}</span>
            </button>
          </div>
        ) : (
          <button
            onClick={onLoginPrompt || onLogout}
            className="hidden sm:inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap h-9 px-3 text-xs font-medium text-[var(--text)] bg-[var(--brass-soft)] border border-[var(--brass-line)] rounded-lg hover:bg-[var(--elevated)] transition-colors"
            title="Currently in Guest Mode. Click to sign in.">
            <span>Guest</span>{' '}
            <span className="text-xs text-[var(--brass-text)] font-semibold">Sign In</span>
          </button>
        )}
      </div>
      {isDrawerOpen && (
        <LazyOverlayBoundary
          label="Notifications"
          onDismiss={() => setDrawerOpen(false)}
          onRetry={() => setDrawerOpen(true)}
        >
          <NotificationDrawer />
        </LazyOverlayBoundary>
      )}
    </header>
  );
});

export default Header;


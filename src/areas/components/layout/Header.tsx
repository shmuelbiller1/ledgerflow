// Keep translations reachable for the structural module guard.
import { t as _t } from '../../locales/i18n';
import React from 'react';
import { Menu, Search, Sun, Moon, Compass, ShieldCheck, HelpCircle, Bell, Users, Headphones, PanelLeftClose, PanelLeftOpen } from 'lucide-react';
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
import { layoutWords } from '../../locales/areas/layout';
import { useArea } from '../../locales/useArea';
import { stateWord } from '../../lib/stateWord';

interface HeaderProps {
  onLogout?: () => void;
  onLoginPrompt?: () => void;
}

/** Workspace top navigation bar with search, quick create, theme toggle, and notifications. */
const Header = React.memo(function Header({ onLogout, onLoginPrompt }: HeaderProps) {
  const words = useArea(layoutWords);
  const user = useAuthStore(state => state.user);
  const currentWorkspaceId = useAuthStore(state => state.currentWorkspaceId);
  const workspaces = useAuthStore(state => state.workspaces);
  const setSidebarOpen = useUIStore(s => s.setSidebarOpen);
  const isSidebarOpen = useUIStore(s => s.isSidebarOpen);
  const setDesktopSidebarOpen = useUIStore(s => s.setDesktopSidebarOpen);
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
        <button
          type="button"
          aria-label={words(isSidebarOpen ? 'header.closeMenu' : 'header.openMenu')}
          title={words(isSidebarOpen ? 'header.closeMenu' : 'header.openMenu')}
          aria-expanded={isSidebarOpen}
          onClick={() => setDesktopSidebarOpen(!isSidebarOpen)}
          className="hidden lg:inline-flex btn-quiet btn-icon -ms-2"
        >
          {isSidebarOpen
            ? <PanelLeftClose aria-hidden="true" size={20} className="rtl:rotate-180" />
            : <PanelLeftOpen aria-hidden="true" size={20} className="rtl:rotate-180" />}
        </button>
        <button aria-label={words('header.openNavigationMenu')}
          onClick={() => setSidebarOpen(true)}
          className="lg:hidden btn-quiet btn-icon -ms-2"
        >
          <Menu aria-hidden="true" size={20} />
        </button>
        
        <div className="hidden lg:flex min-w-0 items-center gap-2 font-mono text-xs text-[var(--muted)]">
          <Compass aria-hidden="true" size={15} className="text-[var(--brass-text)] shrink-0" />
          <span className="text-[var(--text)] font-semibold truncate max-w-[220px]" title={currentWorkspace?.name || words('header.mainLedger')}>{currentWorkspace?.name || words('header.mainLedger')}</span>
          <span className="text-[var(--faint)]">·</span>
          <span className={`shrink-0 px-2 py-0.5 rounded text-xs font-semibold uppercase tracking-wider ${
            currentRole === 'owner' ? 'bg-[var(--brass-soft)] text-[var(--brass-text)] border border-[var(--brass-line)]' :
            currentRole === 'accountant' ? 'bg-[var(--pos)]/10 text-[var(--pos)] border border-[var(--pos)]/25' :
            currentRole === 'bookkeeper' ? 'bg-[var(--warn)]/10 text-[var(--warn)] border border-[var(--warn-line)]/20' :
            'bg-[var(--surface)] text-[var(--muted)] border border-[var(--line)]'
          }`} title={words('header.yourCurrentRoleWorkspace', { currentRole: stateWord(currentRole) })}>
            {stateWord(currentRole)}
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
              <span className="text-xs font-mono text-[var(--muted)]">{words('header.active', { count: collaborators.length })}</span>
            </div>
          )}
        </div>
      </div>

      {/* Coordinate Search Command Bar */}
      <div className="flex items-center gap-4 flex-1 min-w-0 justify-center max-w-xl w-full hidden md:flex">
        <button 
          onClick={() => setCommandPaletteOpen(true)}
          className="btn-tonal w-full flex items-center gap-2.5 text-[var(--muted)] text-[0.8125rem] shadow-sm group"
        >
          <Search aria-hidden="true" size={15} className="text-[var(--faint)] group-hover:text-[var(--brass-text)] transition-colors" />
          <span className="font-mono text-xs text-[var(--faint)] truncate">
            {words('header.searchTypeWhatYouWant')}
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
          className="md:hidden btn-quiet btn-icon -ms-1"
          title={words('header.searchTypeWhatYouWant')}
          aria-label={words('header.searchTypeWhatYouWant')}
        >
          <Search aria-hidden="true" size={18} />
        </button>

        {/* Help & Guide Button */}
        <button
          onClick={() => setActiveTab('help' as unknown as string)}
          className="btn-quiet btn-icon"
          title={words('header.openHelpOperationalGuide')}
          aria-label={words('header.openHelpOperationalGuide')}
        >
          <HelpCircle aria-hidden="true" size={17} />
        </button>

        {/* Support: one press from every screen; for platform admins it is the inbox of every user's messages */}
        {user && (
          <button
            type="button"
            onClick={() => setActiveTab('support' as unknown as string)}
            // phones keep the header's existing buttons within the width; there Support stays in the menu
            className="hidden sm:inline-flex btn-quiet btn-icon"
            title={isAdmin ? words('header.supportInboxMessagesFromAll') : words('header.contactSupport')}
            aria-label={isAdmin ? words('header.supportInbox') : words('header.contactSupport')}
          >
            <Headphones aria-hidden="true" size={17} />
          </button>
        )}

        {/* Notification Bell */}
        <button
          onClick={() => setDrawerOpen(true)}
          className="btn-quiet btn-icon relative"
          title={words('header.openNotifications')}
          aria-label={unread > 0 ? words('header.openNotificationsUnread', { unread }) : words('header.openNotifications')}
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
          className="hidden sm:inline-flex btn-quiet btn-icon"
          title={words('header.toggleLightDarkMapView')}
         aria-label={words('header.toggleLightDarkMapView')}>
          {isDark ? <Sun aria-hidden="true" size={17} /> : <Moon aria-hidden="true" size={17} />}
        </button>

        <QuickCreateMenu />

        {user ? (
          <div className="flex items-center gap-2">
            {isAdmin && (
              <button
                onClick={() => setActiveTab('system-command-center' as unknown as string)}
                title={words('header.openAdminControlPanel')}
                className="hidden sm:inline-flex min-h-9 items-center gap-1.5 px-2.5 py-1 text-xs font-mono font-bold text-[var(--brass-text)] bg-[var(--brass-soft)] hover:bg-[var(--brass)] hover:text-[var(--on-brass)] border border-[var(--brass-line)] rounded-md transition-colors cursor-pointer"
              >
                <ShieldCheck aria-hidden="true" size={12} />
                <span>{words('header.adminPanel')}</span>
              </button>
            )}
            <button
              type="button"
              onClick={onLogout}
              aria-label={words(isAdmin ? 'header.loggedAsAdministratorClickLog' : 'header.loggedAsClickLogOut', { email: user.email || words('header.user') })}
              title={words(isAdmin ? 'header.loggedAsAdministratorClickLog' : 'header.loggedAsClickLogOut', { email: String(user.email) })}
              className="h-11 w-11 rounded-full bg-[var(--brass-soft)] border border-[var(--brass-line)] flex items-center justify-center text-[var(--brass-text)] text-xs font-mono font-bold cursor-pointer hover:bg-[var(--brass)] hover:text-[var(--on-brass)] transition-colors"
            >
              <span aria-hidden="true">{user.email?.[0]?.toUpperCase() || 'S'}</span>
            </button>
          </div>
        ) : (
          <button
            onClick={onLoginPrompt || onLogout}
            className="hidden sm:inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap h-9 px-3 text-xs font-medium text-[var(--text)] bg-[var(--brass-soft)] border border-[var(--brass-line)] rounded-lg hover:bg-[var(--elevated)] transition-colors"
            title={words('header.currentlyGuestModeClickSign')}>
            <span>{words('header.guest')}</span>{' '}
            <span className="text-xs text-[var(--brass-text)] font-semibold">{words('header.sign')}</span>
          </button>
        )}
      </div>
      {isDrawerOpen && (
        <LazyOverlayBoundary
          label={words('header.notifications')}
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


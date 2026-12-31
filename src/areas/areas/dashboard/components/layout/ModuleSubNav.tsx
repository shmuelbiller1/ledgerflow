import React, { useRef, useEffect } from 'react';
import { cn } from '../../lib/utils';
import { APP_TABS, isTabVisible } from '../../config/registry';
import { useAuthStore } from '../../stores/useAuthStore';
import { useUIStore } from '../../stores/useUIStore';
import { businessKinds } from '../../lib/businessKinds';
import { topicForTab, topicLabel } from '../../ui/toolTopics';

interface ModuleSubNavProps {
  activeTab: string;
  onTabChange: (tabId: string) => void;
}

export default function ModuleSubNav({ activeTab, onTabChange }: ModuleSubNavProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const user = useAuthStore(s => s.user);
  const isGuest = useAuthStore(s => s.isGuest);
  useAuthStore(s => s.userProfile);
  const isOwner = useAuthStore(s => s.isAdmin);
  const language = useUIStore(s => s.language);
  const isProMode = useUIStore(s => s.isProMode);
  const developerMode = useUIStore(s => s.developerMode);
  // BB-07: a module turned off leaves the menu
  const businessType = businessKinds(useAuthStore(s => s.getCurrentWorkspace()));
  const modules = useAuthStore(s => s.getCurrentWorkspace()?.modules);
  
  useEffect(() => {
    const strip = scrollRef.current;
    if (!strip) return;
    const revealActive = (behavior: ScrollBehavior) => {
      const activeElement = strip.querySelector<HTMLButtonElement>('[data-state="active"]');
      if (activeElement) {
        // scroll the strip only: scrollIntoView would also move the browser's Tab starting point
        // (keyboard users would skip "Skip to content") and could scroll the page
        strip.scrollTo?.({ left: activeElement.offsetLeft - strip.clientWidth / 2 + activeElement.clientWidth / 2, behavior });
      }
    };
    revealActive('smooth');
    // D-95: a phone turned sideways (or a resized window) keeps the current page in view
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => revealActive('auto'));
    observer.observe(strip);
    return () => observer.disconnect();
  }, [activeTab]);

  const currentTabDef = APP_TABS.find(t => t.id === activeTab);
  const currentTopic = topicForTab(activeTab);
  if (!currentTabDef || !currentTopic) return null;
  
  // Page buttons at the top share the same topic list as Show all tools, More and search.
  // The assistant's sandbox requires a signed-in person; keep its active page visible when opened from All tools.
  const groupTabs = APP_TABS.filter(t => topicForTab(t.id) === currentTopic && (t.id !== 'copilot' || t.id === activeTab || (!isGuest && user && !user.isAnonymous)) && (isTabVisible(t, { isOwner, isProMode, developerMode, modules, businessType }) || (t.id === activeTab && isTabVisible(t, { isOwner, isProMode, developerMode, modules, showAll: true }))));
  
  if (groupTabs.length <= 1) return null;

  return (
    <div className="bg-[var(--surface)] border-b border-[var(--line)] px-4 sm:px-6 z-20 shadow-2xs">
      <div 
        ref={scrollRef}
        data-testid="module-navigation"
        role="navigation"
        aria-label={topicLabel(currentTopic, language)}
        className="flex overflow-x-auto no-scrollbar items-center gap-1.5 py-2.5"
      >
        {groupTabs.map(tab => {
          const isActive = activeTab === tab.id;
          const Icon = tab.icon;
          return (
            <button
              key={tab.id}
              data-state={isActive ? 'active' : 'inactive'}
              aria-current={isActive ? 'page' : undefined}
              onClick={() => onTabChange(tab.id)}
              className={cn(
                // D-78/D-95: whole labels (never shrunk into each other), 44px targets, visible focus
                "option-state flex shrink-0 min-h-11 min-w-11 items-center gap-2 px-3.5 py-1.5 rounded-lg text-xs whitespace-nowrap transition-all cursor-pointer border focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[var(--focus)]",
                isActive
                  ? ""
                  : "bg-[var(--panel)]/80 text-[var(--muted)] font-medium border-[var(--line)] hover:text-[var(--text)] hover:border-[var(--brass-line)]/50 hover:bg-[var(--elevated)]"
              )}
            >
              {Icon && <Icon size={14} aria-hidden="true" className="text-[var(--brass-text)]" />}
              <span>{tab.label[language] || tab.label.en}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}


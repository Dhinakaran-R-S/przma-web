'use client';

import { VAULT_NAME } from '@/lib/labels';
import { rememberDestination } from '@/lib/app-shell/destination';
import { useEffect, useState } from 'react';
import { useRouter, usePathname } from 'next/navigation';
import AppHeader from '@/components/app-shell/AppHeader';
import SideNav, { OliTab } from '@/components/app-shell/SideNav';
import Drawer, { DrawerAction } from '@/components/app-shell/Drawer';
import SyncStatusBar from '@/components/app-shell/SyncStatusBar';
import ReminderToasts from '@/components/app-shell/ReminderToasts';
import { useAuth } from '@/lib/app-shell/AuthContext';
import { ThemeProvider, useTheme } from '@/lib/app-shell/ThemeContext';
import { requestPersistentStorage } from '@/lib/pzdb/files-vault';
import { sectionsMissingFromPlan } from '@/lib/backend/security';
import { AccessProvider, useAccess, planCode } from '@/lib/app-shell/AccessContext';
import { useUnreadCounts } from '@/lib/backend/useUnreadCount';
import { ChatLiveProvider } from '@/lib/app-shell/ChatLiveContext';
import '@/components/vault/vault.css';
import '@/components/app-shell/mobile.css';
import '@/components/app-shell/theme-bridge.css';
import '@/components/app-shell/polish.css';
import '@/components/plans/plans.css';

/**
 * The real, routed app shell. Every screen under this route group gets a
 * real URL (/vault, /notes, /circles, ...) instead of living behind tab
 * state on "/" — bookmarkable, shareable, browser back/forward works, and
 * each screen can be reasoned about independently.
 *
 * "/" itself (src/app/page.tsx) is login-only now; a successful login
 * redirects here. This layout redirects back to "/" if there's no session,
 * so every route under it is implicitly auth-gated in one place rather than
 * each page checking for itself.
 */

const TAB_PATHS: Record<OliTab, string> = {
  oli: '/oli',
  search: '/search',
  vault: '/vault',
  circles: '/circles',
  commons: '/commons',
  notes: '/notes',
  canvas: '/canvas',
  activity: '/activity',
  notifications: '/notifications',
  calendar: '/calendar',
  time: '/time',
  chat: '/chat',
  create: '/create',
};

const PAGE_NAMES: Record<OliTab, string> = {
  oli: 'Home', search: 'Search', vault: VAULT_NAME, circles: 'Circles', commons: 'Commons', notes: 'Notes', canvas: 'Canvas',
  activity: 'Activity', notifications: 'Notifications', calendar: 'Calendar', time: 'Time', chat: 'Chats', create: 'Create',
};

function pathToTab(pathname: string): OliTab | null {
  const entry = (Object.entries(TAB_PATHS) as [OliTab, string][]).find(([, p]) => pathname.startsWith(p));
  return entry ? entry[0] : null;
}

function AppShellInner({ children }: { children: React.ReactNode }) {
  const { session, sessionLoaded, logout } = useAuth();
  const { isDark, toggleTheme } = useTheme();
  const router = useRouter();
  const pathname = usePathname();
  const [drawerOpen, setDrawerOpen] = useState(false);
  const unread = useUnreadCounts(session?.token, pathname);
  // Sections the plan does not include are left out of the menu.
  const { access, label: planLabel, displayName } = useAccess();
  const missing = sectionsMissingFromPlan(access) as OliTab[];

  // Ctrl+K (or Cmd+K) opens search from anywhere; the tab name says where you are.
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        router.push('/search');
      }
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [router]);
  useEffect(() => {
    const tab = pathToTab(pathname);
    document.title = tab ? `${PAGE_NAMES[tab]} · Oli` : 'Oli';
  }, [pathname]);

  useEffect(() => {
    if (sessionLoaded && !session) {
      rememberDestination(pathname);
      router.replace('/');
    }
  }, [sessionLoaded, session, router, pathname]);

  useEffect(() => {
    if (!session) return;
    // Best-effort — a real user hit an orphaned-blob bug this fix targets.
    // The browser may still say no; that's a real, honest possible outcome,
    // not something to retry-loop on.
    requestPersistentStorage().then(({ granted, supported }) => {
      if (supported && !granted) {
        console.warn('requestPersistentStorage: browser declined — OPFS data remains evictable under storage pressure.');
      }
    });
  }, [session]);

  const onDrawerAction = (action: DrawerAction) => {
    if (action === 'settings') return router.push('/settings');
    if (action === 'subscription') return router.push('/plans');
    if (action === 'profile') return router.push('/account');
    if (action === 'search') return router.push('/search');
    if (action === 'notifications') return router.push('/notifications');
    alert(`"${action}" isn't wired up yet in the browser version.`);
  };

  if (!sessionLoaded || !session) {
    return null; // brief — the redirect above fires immediately once we know there's no session
  }

  return (
    <ChatLiveProvider did={session.did} token={session.token}>
    <div className={`oli-app${isDark ? ' dark' : ''}`} data-theme={isDark ? 'dark' : 'light'}>
      <AppHeader
        isDark={isDark}
        onToggleTheme={toggleTheme}
        onOpenDrawer={() => setDrawerOpen(true)}
        onBack={() => router.push('/oli')}
        onSearch={() => router.push('/search')}
        name={displayName || session.nickname}
        plan={planLabel || undefined}
        planCode={planCode(access?.plan)}
        onOpenPlans={() => router.push('/plans')}
      />

      <SyncStatusBar did={session.did} token={session.token} />
      <ReminderToasts token={session.token} />

      <div className="oli-body">
        <SideNav active={pathToTab(pathname)} onSelect={(tab) => router.push(TAB_PATHS[tab])} chatBadge={unread.chats} notificationBadge={unread.notifications} hidden={missing} />
        <main className="oli-content">{children}</main>
      </div>

      <Drawer
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        onAction={onDrawerAction}
        onLogout={async () => {
          await logout();
          router.replace('/');
        }}
        nickname={displayName || session.nickname}
        email=""
        plan={planLabel || undefined}
      />
    </div>
    </ChatLiveProvider>
  );
}

export default function AppLayout({ children }: { children: React.ReactNode }) {
  return (
    <ThemeProvider>
      <AccessProvider>
        <AppShellInner>{children}</AppShellInner>
      </AccessProvider>
    </ThemeProvider>
  );
}

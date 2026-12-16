'use client';

import { useCallback, useEffect, useState } from 'react';
import { PAGE_SIZE, mergeMessages, sentAtToDate, toChronological, type Activity } from '@/lib/backend/chat';
import {
  NOTIFICATION_SWITCHES,
  getNotificationSettings,
  listNotifications,
  markNotificationsRead,
  updateNotificationSettings,
  type NotificationSettings,
  type NotificationSettingsInput,
} from '@/lib/backend/notifications';
import { useBackendSubscription } from '@/lib/backend/useBackendSubscription';
import Icon, { type IconName } from '@/components/app-shell/Icon';
import '@/components/commons/commons.css'; // the filter chips

const message = (err: unknown) => (err instanceof Error ? err.message : String(err));
/** How long a new notification stays marked as new before it counts as seen. */
const SEEN_AFTER_MS = 1500;

/** The kinds the backend files notifications under, as the person sees them, and where each one leads. */
const KINDS: { id: string; label: string; icon: IconName; href: string }[] = [
  { id: 'calendar', label: 'Calendar', icon: 'calendar', href: '/calendar' },
  { id: 'circle', label: 'Circles', icon: 'users', href: '/circles' },
  { id: 'follow', label: 'People', icon: 'user', href: '/chat?view=contacts&tab=requests' },
];
const kindOf = (category: string | null | undefined) => KINDS.find((k) => k.id === category);

function whenLabel(sentAt: number | null | undefined): string {
  const d = sentAtToDate(sentAt);
  return d ? d.toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '';
}

export default function NotificationsContainer({ token, onOpen }: { token: string; /** Opens the screen a notification is about. */ onOpen?: (href: string) => void }) {
  const [category, setCategory] = useState<string>('');
  const [alerts, setAlerts] = useState<NotificationPermission | 'unsupported'>('unsupported');
  // Read after mounting: the server render has no Notification.
  useEffect(() => setAlerts(typeof Notification === 'undefined' ? 'unsupported' : Notification.permission), []);
  const [items, setItems] = useState<Activity[]>([]); // oldest first
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [settings, setSettings] = useState<NotificationSettings>({});
  const [showSettings, setShowSettings] = useState(false);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const page = await listNotifications(token, { unreadOnly, category: category || undefined });
      setItems(toChronological(page));
      setHasMore(page.length >= PAGE_SIZE);
      setError(null);
    } catch (err) {
      setError(message(err));
    } finally {
      setLoaded(true);
    }
  }, [token, unreadOnly, category]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    getNotificationSettings(token).then(setSettings).catch((err) => setError(message(err)));
  }, [token]);

  // A new notification arrived somewhere: pull the fresh list.
  useBackendSubscription('notificationReceived', {}, () => void load(), token);

  async function loadMore() {
    if (items.length === 0) return;
    try {
      const page = await listNotifications(token, { unreadOnly, category: category || undefined, before: items[0].id ?? undefined });
      setItems((cur) => mergeMessages(cur, page));
      setHasMore(page.length >= PAGE_SIZE);
    } catch (err) {
      setError(message(err));
    }
  }

  async function markAllRead() {
    setBusy(true);
    try {
      await markNotificationsRead(token);
      await load();
    } catch (err) {
      setError(message(err));
    } finally {
      setBusy(false);
    }
  }

  async function toggle(field: keyof NotificationSettingsInput) {
    const next = !(settings[field] ?? true);
    const before = settings;
    setSettings({ ...settings, [field]: next }); // show the change at once…
    try {
      setSettings(await updateNotificationSettings({ [field]: next }, token));
    } catch (err) {
      setSettings(before); // …and put it back if the backend said no
      setError(message(err));
    }
  }

  const newestFirst = [...items].reverse();
  const unread = items.filter((n) => n.read === false).length;

  // Seen is read, as in a chat: after a moment on this screen (tab in front, all kinds shown) the new ones are marked read.
  // The dots stay for that moment so the person can see what is new.
  useEffect(() => {
    if (unread === 0 || category !== '') return;
    let cancelled = false;
    const markSeen = () => {
      if (cancelled || document.visibilityState !== 'visible') return;
      setItems((cur) => cur.map((n) => (n.read === false ? { ...n, read: true } : n)));
      void markNotificationsRead(token).catch((err) => {
        setError(message(err));
        void load();
      });
    };
    const timer = setTimeout(markSeen, SEEN_AFTER_MS);
    document.addEventListener('visibilitychange', markSeen);
    return () => {
      cancelled = true;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', markSeen);
    };
  }, [unread, category, token, load]);

  return (
    <div className="oli-content-inner" style={{ flex: 1, display: 'flex', flexDirection: 'column', minHeight: 0 }}>
      <div className="oli-screen-head">
        <h1>Notifications</h1>
        <p>{unread > 0 ? `${unread} unread` : 'You are all caught up'}</p>
      </div>

      <div style={{ display: 'flex', gap: 8, padding: '10px 15px 4px', flexWrap: 'wrap', alignItems: 'center' }}>
        <div className="oli-chat-toggle" style={{ margin: 0, padding: 4 }}>
          <button className={!unreadOnly ? 'active' : ''} onClick={() => setUnreadOnly(false)} data-testid="filter-all">All</button>
          <button className={unreadOnly ? 'active' : ''} onClick={() => setUnreadOnly(true)} data-testid="filter-unread">Unread</button>
        </div>
        <div className="commons-kinds" role="group" aria-label="Kind">
          {[{ id: '', label: 'All kinds' }, ...KINDS].map((k) => (
            <button
              key={k.id || 'all'}
              type="button"
              className={`commons-kind${category === k.id ? ' active' : ''}`}
              aria-pressed={category === k.id}
              onClick={() => setCategory(k.id)}
              data-testid={`kind-${k.id || 'all'}`}
            >
              {k.label}
            </button>
          ))}
        </div>
        <button className="oli-btn oli-btn-sm" onClick={() => void markAllRead()} disabled={busy || unread === 0} data-testid="mark-all-read">Mark all read</button>
        <button className="oli-btn oli-btn-sm" onClick={() => setShowSettings((v) => !v)} aria-expanded={showSettings} data-testid="toggle-settings">
          {showSettings ? 'Hide settings' : 'Settings'}
        </button>
      </div>

      {error && <div className="auth-msg error" role="alert" style={{ margin: '4px 15px' }}>{error}</div>}

      {showSettings && (
        <div style={{ padding: '4px 15px' }} data-testid="settings-panel">
          {NOTIFICATION_SWITCHES.map((s) => (
            <label key={s.field} className="oli-check-row" style={{ display: 'flex', gap: 8, alignItems: 'center', padding: '6px 0' }}>
              <input type="checkbox" checked={settings[s.field] ?? true} onChange={() => void toggle(s.field)} data-testid={`switch-${s.field}`} />
              <span>
                {s.label}
                <span className="oli-hint" style={{ display: 'block' }}>{s.hint}</span>
              </span>
            </label>
          ))}
          <p className="oli-hint">Calendar reminders and calendar sharing notices are always on.</p>
          {alerts !== 'unsupported' && (
            <div className="oli-check-row" style={{ display: 'flex', gap: 8, alignItems: 'center', padding: '6px 0' }} data-testid="desktop-alerts">
              <span>
                Desktop alerts
                <span className="oli-hint" style={{ display: 'block' }}>
                  {alerts === 'granted' ? 'On: reminders also pop up when this tab is in the background.' : alerts === 'denied' ? 'Blocked in your browser settings.' : 'Get reminders even when you are in another tab.'}
                </span>
              </span>
              {alerts === 'default' && (
                <button className="oli-btn oli-btn-sm" onClick={() => void Notification.requestPermission().then(setAlerts)} data-testid="enable-alerts">
                  Turn on
                </button>
              )}
            </div>
          )}
        </div>
      )}

      <div className="oli-circle-scroll" style={{ padding: '8px 15px' }} data-testid="notification-list">
        {!loaded && <p className="oli-hint">Loading…</p>}
        {loaded && newestFirst.length === 0 && (
          <div className="oli-circle-empty">
            <h3>{unreadOnly ? 'Nothing unread' : 'No notifications yet'}</h3>
            <p>When someone follows you, invites you or shares a calendar, you will see it here.</p>
          </div>
        )}
        {newestFirst.map((n) => (
          <div
            key={n.id}
            className="oli-member-row"
            data-testid="notification-row"
            data-unread={n.read === false ? 'true' : 'false'}
            {...(onOpen && kindOf(n.category)
              ? {
                  role: 'button',
                  tabIndex: 0,
                  style: { cursor: 'pointer' },
                  onClick: () => onOpen(kindOf(n.category)!.href),
                  onKeyDown: (e: React.KeyboardEvent) => e.key === 'Enter' && onOpen(kindOf(n.category)!.href),
                }
              : {})}
          >
            {n.read === false && <span className="oli-online-dot" aria-label="unread" data-testid="unread-dot" />}
            <span className="row-icon" aria-hidden="true"><Icon name={kindOf(n.category)?.icon ?? 'bell'} size={17} strokeWidth={1.8} /></span>
            <span className="oli-member-info">
              <span className="oli-member-name">{n.text || n.content || n.activityType}</span>
              <span className="oli-hint">
                {kindOf(n.category)?.label ? `${kindOf(n.category)!.label} · ` : ''}
                {whenLabel(n.sentAt)}
              </span>
            </span>
          </div>
        ))}
        {hasMore && (
          <button className="oli-btn oli-btn-sm" style={{ alignSelf: 'center' }} onClick={() => void loadMore()} data-testid="load-more">Load older</button>
        )}
      </div>
    </div>
  );
}

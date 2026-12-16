'use client';

import Icon from '@/components/app-shell/Icon';
import { useCallback, useEffect, useState } from 'react';
import { listActivity, type ActivityEntry } from '@/lib/pzdb/activity-log';
import { vaultNameFor } from '@/lib/pzdb/vault-naming';
import { buildFeed, groupByDay } from '@/lib/activity-feed';

/** How often the on-device log is re-read. */
const DEVICE_REFRESH_MS = 5000;

/**
 * Activity: what I did on this device (uploads, messages, events, shares…). Notices from other people, such as new
 * followers, circle invites and calendar reminders, are on the Notifications screen: the backend keeps those, and
 * it keeps no history of my own actions, so this list is the only place that remembers them.
 */
export default function ActivityContainer({ did }: { did: string; token?: string }) {
  const [device, setDevice] = useState<ActivityEntry[]>([]);
  const [ready, setReady] = useState(false);

  const loadDevice = useCallback(async () => {
    try {
      setDevice(await listActivity(vaultNameFor(did)));
    } catch (err) {
      console.warn('activity: could not read the local log', err);
    } finally {
      setReady(true);
    }
  }, [did]);

  useEffect(() => {
    void loadDevice();
    const timer = setInterval(() => void loadDevice(), DEVICE_REFRESH_MS);
    return () => clearInterval(timer);
  }, [loadDevice]);

  const items = buildFeed(device, []);

  return (
    <div className="oli-content-inner" data-testid="activity-status" data-status={ready ? 'ready' : 'loading'}>
      <div className="oli-screen-head">
        <h1>Activity</h1>
        <p>Your recent actions in the app.</p>
      </div>

      {ready && items.length === 0 ? (
        <div className="empty" style={{ padding: '24px 15px' }}>
          <p>No activity yet</p>
          <span>Upload a file, send a message or add a schedule to see it here.</span>
        </div>
      ) : (
        <div style={{ padding: '0 15px' }}>
          {groupByDay(items).map((group) => (
            <section key={group.day} data-testid="day-group">
              <h2 className="oli-section-title" style={{ margin: '12px 0 4px' }}>{group.day}</h2>
              {group.items.map((e) => (
                <div
                  key={e.key}
                  data-testid="activity-row"
                  data-source={e.source}
                  style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '8px 4px', borderBottom: '1px solid var(--oli-border, #eee6d8)' }}
                >
                  <span className="row-icon"><Icon name={e.icon} size={17} /></span>
                  <span style={{ flex: 1 }}>{e.text}</span>
                  <span className="oli-hint">
                    {e.at ? new Date(e.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : ''}
                  </span>
                </div>
              ))}
            </section>
          ))}
          <p className="oli-hint" style={{ padding: '10px 0 20px' }}>
            Your own actions are remembered in this browser only; another device has its own list. Notices from other people are under Notifications.
          </p>
        </div>
      )}
    </div>
  );
}

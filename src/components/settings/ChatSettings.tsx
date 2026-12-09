'use client';

import { useCallback, useEffect, useState } from 'react';
import {
  getChatLimits,
  getChatPrivacy,
  listDevices,
  removeDevice,
  setChatPrivacy,
  type ChatDevice,
  type ChatLimits,
  type ChatPrivacy,
} from '@/lib/backend/chat-extra';
import { deviceId } from '@/lib/backend/device-id';

const msg = (err: unknown) => (err instanceof Error ? err.message : String(err));
const when = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleString() : '—');

/** Who sees me, what my plan allows in chat, and the devices messages are delivered to. */
export default function ChatSettings({ token }: { token: string }) {
  const [privacy, setPrivacy] = useState<ChatPrivacy | null>(null);
  const [limits, setLimits] = useState<ChatLimits | null>(null);
  const [devices, setDevices] = useState<ChatDevice[]>([]);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const [p, l, d] = await Promise.allSettled([getChatPrivacy(token), getChatLimits(token), listDevices(token)]);
    if (p.status === 'fulfilled') setPrivacy(p.value);
    if (l.status === 'fulfilled') setLimits(l.value);
    if (d.status === 'fulfilled') setDevices(d.value);
    const failed = [p, l, d].find((r) => r.status === 'rejected') as PromiseRejectedResult | undefined;
    setError(failed ? msg(failed.reason) : null);
  }, [token]);

  useEffect(() => {
    void load();
  }, [load]);

  async function change(changes: Parameters<typeof setChatPrivacy>[0]) {
    setError(null);
    try {
      setPrivacy(await setChatPrivacy(changes, token));
    } catch (err) {
      setError(msg(err));
    }
  }

  async function forget(id: string) {
    setError(null);
    try {
      await removeDevice(id, token);
      await load();
    } catch (err) {
      setError(msg(err));
    }
  }

  const thisDevice = deviceId();
  const who = (value: string | null | undefined, key: 'lastSeen' | 'online', label: string) => (
    <label className="oli-check-row" style={{ justifyContent: 'space-between' }}>
      {label}
      <select className="auth-input" style={{ width: 'auto' }} value={value ?? 'contacts'} onChange={(e) => void change({ [key]: e.target.value })} data-testid={`privacy-${key}`}>
        <option value="contacts">My contacts</option>
        <option value="nobody">Nobody</option>
      </select>
    </label>
  );

  return (
    <div className="settings-section" style={{ padding: '0 15px 24px', display: 'flex', flexDirection: 'column', gap: 14 }} data-testid="chat-settings">
      {error && <div className="auth-msg error" role="alert">{error}</div>}

      {privacy && (
        <div className="form-group">
          <label className="form-label">Chat privacy</label>
          {who(privacy.online, 'online', 'Who sees that I am online')}
          {who(privacy.lastSeen, 'lastSeen', 'Who sees when I was last seen')}
          <label className="oli-check-row">
            <input type="checkbox" checked={privacy.readReceipts !== false} onChange={(e) => void change({ readReceipts: e.target.checked })} data-testid="privacy-receipts" />{' '}
            Send read receipts
          </label>
          <p className="oli-hint">
            “My contacts” also includes people you have a direct chat with. Hiding your last seen or read receipts also hides other people&apos;s from you.
          </p>
        </div>
      )}

      {limits && (
        <div className="form-group" data-testid="chat-limits">
          <label className="form-label">Chat limits on the {limits.plan} plan</label>
          <p className="oli-hint">
            Circle: {limits.groupMembers} members, {limits.groupAudience} read-only audience. Attachments: images {limits.imageMb} MB,
            audio {limits.audioMb} MB, video {limits.videoMb} MB, documents {limits.documentMb} MB (this browser sends at most 100 MB).
          </p>
        </div>
      )}

      {devices.length > 0 && (
        <div className="form-group">
          <label className="form-label">Chat devices</label>
          <p className="oli-hint">Messages wait for each of these until it has them. Remove ones you no longer use.</p>
          {devices.map((d) => (
            <div key={d.deviceId} className="oli-member-row" data-testid="device-row">
              <span className="oli-member-info">
                <span className="oli-member-name">
                  {d.name || d.platform} {d.deviceId === thisDevice && <span className="oli-role-pill">this browser</span>}
                </span>
                <span className="oli-hint">last seen {when(d.lastSeenAt)}</span>
              </span>
              {d.deviceId !== thisDevice && d.deviceId && (
                <button className="ghost-btn danger" onClick={() => void forget(d.deviceId!)} data-testid="device-remove">Remove</button>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

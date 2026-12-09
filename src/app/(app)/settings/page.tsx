'use client';

import Link from 'next/link';
import SecuritySection from '@/components/settings/SecuritySection';
import { useAuth } from '@/lib/app-shell/AuthContext';
import { useTheme } from '@/lib/app-shell/ThemeContext';

export default function SettingsRoute() {
  const { session } = useAuth();
  const { isDark, toggleTheme } = useTheme();

  return (
    <div className="oli-content-inner">
      <div className="oli-screen-head">
        <h1>Settings</h1>
        <p>Identity · Appearance · Access</p>
      </div>
      <div className="settings-section" style={{ padding: '16px 15px' }}>
        <div className="form-group">
          <label className="form-label">Appearance</label>
          <button className="ghost-btn" onClick={toggleTheme}>
            {isDark ? '☀️ Switch to Light' : '🌙 Switch to Dark'}
          </button>
        </div>
        <div className="form-group">
          <label className="form-label">Signed in as</label>
          <div>{session?.nickname}</div>
        </div>
        <div className="form-group">
          <label className="form-label">Chat privacy and devices</label>
          <Link className="ghost-btn" href="/chat?view=privacy">Open in Chats</Link>
        </div>
      </div>
      {session && <SecuritySection token={session.token} />}
    </div>
  );
}

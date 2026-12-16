'use client';

import { OliMark } from './AppHeader';
import { useEffect, useRef, useState } from 'react';
import { clearSessionEndNotice, readSessionEndNotice } from '@/lib/backend/session-end';
import { MIN_PASSWORD, checkNewAccount } from '@/lib/account-rules';
import './auth-forms.css';

type Account = { username: string; email: string; firstName: string; lastName: string; password: string };
/** What the server uses to tell a person from a script. */
type Check = { website: string; fillMs: number };

/**
 * The sign-in screen.
 *
 * With forms (lib/auth-mode.ts = "app"): people sign in, create an account or ask for a
 * new password here. The details go to this app's server, which passes them to Keycloak.
 * Without: one button that opens Keycloak's own page.
 */
export default function AuthScreen({
  onSignIn,
  withForms = false,
  onPassword,
  onRegister,
  onForgot,
}: {
  onSignIn: () => void;
  withForms?: boolean;
  onPassword?: (username: string, password: string) => Promise<void>;
  /** Resolves with a message when the person has something to do first (confirm an email). */
  onRegister?: (account: Account, check: Check) => Promise<string | void>;
  onForgot?: (identifier: string) => Promise<string>;
}) {
  const [notice, setNotice] = useState<string | null>(null);
  // Read after mounting: the server render has no browser storage.
  useEffect(() => setNotice(readSessionEndNotice()), []);

  return (
    <div className="auth-wrap">
      <div className="auth-card">
        <div className="auth-logo">
          <OliMark size={34} />
          <span className="auth-logo-name">Oli <small>by PRZMA</small></span>
        </div>
        <p className="auth-light"><span lang="ta">ஒளி</span> · light, for what matters</p>

        {notice && (
          <p className="auth-msg error" role="alert" data-testid="session-ended">
            {notice}
          </p>
        )}

        {withForms && onPassword && onRegister ? (
          <Forms onPassword={onPassword} onRegister={onRegister} onForgot={onForgot} onUsed={() => setNotice(null)} />
        ) : (
          <>
            <p className="auth-hint" style={{ marginBottom: 20 }}>
              Sign in happens on przma&apos;s own login page — your password is never typed into this app.
            </p>
            <button
              className="ghost-btn"
              type="button"
              onClick={() => {
                clearSessionEndNotice();
                onSignIn();
              }}
              data-testid="auth-submit"
            >
              Sign in
            </button>
          </>
        )}
      </div>
    </div>
  );
}

type Mode = 'in' | 'up' | 'forgot';

function Forms({
  onPassword,
  onRegister,
  onForgot,
  onUsed,
}: {
  onPassword: (username: string, password: string) => Promise<void>;
  onRegister: (account: Account, check: Check) => Promise<string | void>;
  onForgot?: (identifier: string) => Promise<string>;
  onUsed: () => void;
}) {
  const [tab, setTab] = useState<Mode>('in');
  const [values, setValues] = useState({ username: '', email: '', firstName: '', lastName: '', password: '', again: '', website: '' });
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const shownAt = useRef(Date.now());

  const set = (key: keyof typeof values) => (e: React.ChangeEvent<HTMLInputElement>) => setValues((v) => ({ ...v, [key]: e.target.value }));

  function choose(next: Mode) {
    setTab(next);
    setError(null);
    setInfo(null);
    shownAt.current = Date.now();
    setValues((v) => ({ ...v, password: '', again: '' }));
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const account = {
      username: values.username.trim().toLowerCase(),
      email: values.email.trim().toLowerCase(),
      firstName: values.firstName.trim(),
      lastName: values.lastName.trim(),
      password: values.password,
    };
    if (tab === 'up') {
      const problem = checkNewAccount(account) ?? (values.password !== values.again ? 'The two passwords are not the same.' : null);
      if (problem) return setError(problem);
    }
    setBusy(true);
    setError(null);
    setInfo(null);
    onUsed();
    clearSessionEndNotice();
    try {
      if (tab === 'forgot') {
        setInfo(await onForgot!(values.username.trim()));
        setBusy(false);
      } else if (tab === 'up') {
        const message = await onRegister(account, { website: values.website, fillMs: Date.now() - shownAt.current });
        if (message) {
          setTab('in');
          setInfo(message);
          setBusy(false);
        }
      } else {
        await onPassword(values.username.trim(), values.password);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setBusy(false);
    }
  }

  const field = (key: keyof typeof values, label: string, props: React.InputHTMLAttributes<HTMLInputElement> = {}) => (
    <label className="auth-field">
      <span className="auth-label">{label}</span>
      <input className="auth-input" value={values[key]} onChange={set(key)} data-testid={`auth-${key}`} required {...props} />
    </label>
  );
  const passwordType = show ? 'text' : 'password';

  return (
    <>
      {tab !== 'forgot' && (
        <div className="auth-tabs" role="tablist">
          <button type="button" role="tab" aria-selected={tab === 'in'} className={`auth-tab${tab === 'in' ? ' active' : ''}`} onClick={() => choose('in')} data-testid="auth-tab-in">
            Sign in
          </button>
          <button type="button" role="tab" aria-selected={tab === 'up'} className={`auth-tab${tab === 'up' ? ' active' : ''}`} onClick={() => choose('up')} data-testid="auth-tab-up">
            Sign up
          </button>
        </div>
      )}

      {tab === 'forgot' && <p className="auth-hint">Enter your username or email. If an account matches, we email you a link to choose a new password.</p>}

      <form className="auth-form" onSubmit={submit} noValidate={tab === 'up'}>
        {tab === 'up' && (
          <div className="auth-row">
            {field('firstName', 'First name', { autoComplete: 'given-name' })}
            {field('lastName', 'Last name', { autoComplete: 'family-name' })}
          </div>
        )}
        {tab === 'up' ? (
          <div className="auth-row">
            {field('username', 'Username', { autoComplete: 'username', autoCapitalize: 'none', spellCheck: false })}
            {field('email', 'Email', { type: 'email', autoComplete: 'email' })}
          </div>
        ) : (
          field('username', 'Username or email', { autoComplete: 'username', autoCapitalize: 'none', spellCheck: false })
        )}
        {tab === 'up' ? (
          <div className="auth-row">
            {field('password', `Password (${MIN_PASSWORD}+ characters)`, { type: passwordType, autoComplete: 'new-password' })}
            {field('again', 'Repeat the password', { type: passwordType, autoComplete: 'new-password' })}
          </div>
        ) : (
          tab === 'in' && field('password', 'Password', { type: passwordType, autoComplete: 'current-password' })
        )}

        {/* A trap for scripts: people never see or fill this. */}
        {tab === 'up' && (
          <div aria-hidden="true" style={{ position: 'absolute', left: '-10000px', width: 1, height: 1, overflow: 'hidden' }}>
            <input tabIndex={-1} autoComplete="off" value={values.website} onChange={set('website')} data-testid="auth-website" />
          </div>
        )}

        {tab !== 'forgot' && (
          <label className="auth-check">
            <input type="checkbox" checked={show} onChange={(e) => setShow(e.target.checked)} /> Show password
          </label>
        )}

        {info && (
          <p className="auth-msg" role="status" data-testid="auth-info">
            {info}
          </p>
        )}
        {error && (
          <p className="auth-msg error" role="alert" data-testid="auth-error">
            {error}
          </p>
        )}

        <button className="auth-submit" type="submit" disabled={busy} data-testid="auth-submit">
          {busy ? 'Please wait…' : tab === 'up' ? 'Sign up' : tab === 'forgot' ? 'Send the email' : 'Sign in'}
        </button>

        {tab === 'in' && onForgot && (
          <button type="button" className="auth-link" onClick={() => choose('forgot')} data-testid="auth-forgot">
            Forgot your password?
          </button>
        )}
        {tab === 'forgot' && (
          <button type="button" className="auth-link" onClick={() => choose('in')} data-testid="auth-back">
            Back to sign in
          </button>
        )}
      </form>
    </>
  );
}

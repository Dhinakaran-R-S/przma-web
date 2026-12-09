import React, { useState, useRef, useEffect, KeyboardEvent, ClipboardEvent } from 'react';
import Icon from './mobile/Icon';

// ─── Types ────────────────────────────────────────────────────────────────────
type AuthView = 'login' | 'register' | 'verify' | 'forgot' | 'reset' | 'sent';

export interface AuthResult {
  token: string;
  did: string;
  nickname: string;
  is_verified: boolean;
}

interface AuthProps {
  onAuthenticated: (result: AuthResult) => void;
}

// ─── Helpers ──────────────────────────────────────────────────────────────────
function invoke<T = unknown>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  return (window as any).__TAURI__?.core.invoke(cmd, args) ?? Promise.reject(new Error('Tauri unavailable'));
}

function passwordStrength(p: string): { score: number; label: string; color: string } {
  let score = 0;
  if (p.length >= 8)  score++;
  if (p.length >= 12) score++;
  if (/[A-Z]/.test(p)) score++;
  if (/[0-9]/.test(p)) score++;
  if (/[^A-Za-z0-9]/.test(p)) score++;
  const labels = ['', 'Weak', 'Fair', 'Good', 'Strong', 'Very strong'];
  const colors = ['', '#ef4444', '#f59e0b', '#3b82f6', '#22c55e', '#10b981'];
  return { score, label: labels[score] ?? '', color: colors[score] ?? '' };
}

// ─── OTP Input ────────────────────────────────────────────────────────────────
function OtpInput({ value, onChange, disabled }: {
  value: string;
  onChange: (v: string) => void;
  disabled?: boolean;
}) {
  const refs = Array.from({ length: 6 }, () => useRef<HTMLInputElement>(null));
  const digits = value.padEnd(6, '').split('').slice(0, 6);

  const update = (idx: number, ch: string) => {
    const next = digits.slice();
    next[idx] = ch;
    onChange(next.join('').replace(/[^0-9]/g, ''));
    if (ch && idx < 5) refs[idx + 1]?.current?.focus();
  };

  const onKey = (idx: number, e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Backspace') {
      if (!digits[idx] && idx > 0) {
        update(idx - 1, '');
        refs[idx - 1]?.current?.focus();
      } else {
        update(idx, '');
      }
    } else if (e.key === 'ArrowLeft' && idx > 0) {
      refs[idx - 1]?.current?.focus();
    } else if (e.key === 'ArrowRight' && idx < 5) {
      refs[idx + 1]?.current?.focus();
    }
  };

  const onPaste = (e: ClipboardEvent<HTMLInputElement>) => {
    e.preventDefault();
    const pasted = e.clipboardData.getData('text').replace(/\D/g, '').slice(0, 6);
    onChange(pasted.padEnd(6, '').slice(0, 6));
    refs[Math.min(pasted.length, 5)]?.current?.focus();
  };

  return (
    <div className="otp-row">
      {refs.map((ref, i) => (
        <input
          key={i}
          ref={ref}
          className="otp-box"
          type="text"
          inputMode="numeric"
          maxLength={1}
          value={digits[i] === ' ' ? '' : digits[i]}
          disabled={disabled}
          onChange={e => {
            const ch = e.target.value.replace(/\D/g, '').slice(-1);
            update(i, ch);
          }}
          onKeyDown={e => onKey(i, e)}
          onPaste={onPaste}
          onFocus={e => e.target.select()}
          autoFocus={i === 0}
        />
      ))}
    </div>
  );
}

// ─── Resend timer ─────────────────────────────────────────────────────────────
function ResendTimer({ onResend, disabled }: { onResend: () => void; disabled: boolean }) {
  const [secs, setSecs] = useState(60);

  useEffect(() => {
    if (secs <= 0) return;
    const t = setTimeout(() => setSecs(s => s - 1), 1000);
    return () => clearTimeout(t);
  }, [secs]);

  const handleResend = () => {
    setSecs(60);
    onResend();
  };

  return (
    <p className="auth-hint">
      Didn't receive it?{' '}
      {secs > 0
        ? <span className="resend-timer">Resend in {secs}s</span>
        : <button className="link-btn" onClick={handleResend} disabled={disabled}>Resend code</button>
      }
    </p>
  );
}

// ─── Main Auth component ──────────────────────────────────────────────────────
export default function Auth({ onAuthenticated }: AuthProps) {
  const [view, setView]           = useState<AuthView>('login');
  const [loading, setLoading]     = useState(false);
  const [error, setError]         = useState('');
  const [success, setSuccess]     = useState('');

  // login
  const [loginNick, setLoginNick]   = useState('');
  const [loginPass, setLoginPass]   = useState('');
  const [showPass, setShowPass]     = useState(false);

  // register
  const [regNick, setRegNick]       = useState('');
  const [regEmail, setRegEmail]     = useState('');
  const [regPass, setRegPass]       = useState('');

  // verify OTP
  const [verifyNick, setVerifyNick] = useState('');
  const [otp, setOtp]               = useState('');

  // forgot / reset
  const [forgotNick, setForgotNick]   = useState('');
  const [forgotEmail, setForgotEmail] = useState('');
  const [resetNick, setResetNick]     = useState('');
  const [resetToken, setResetToken]   = useState('');
  const [resetPass, setResetPass]     = useState('');
  const [resetConf, setResetConf]     = useState('');

  const clearMessages = () => { setError(''); setSuccess(''); };

  const go = (v: AuthView) => { clearMessages(); setView(v); };

  // ─── Handlers ───────────────────────────────────────────────────────────────

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!loginNick.trim() || !loginPass) return;
    clearMessages();
    setLoading(true);
    try {
      const res = await invoke<AuthResult>('auth_login', {
        username: loginNick.trim(),
        password: loginPass,
      });
      onAuthenticated(res);
    } catch (err: unknown) {
      setError(typeof err === 'string' ? err : (err as Error)?.message ?? 'Login failed');
    } finally {
      setLoading(false);
    }
  };

  const handleRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!regNick.trim() || !regPass) return;
    if (regPass.length < 6) { setError('Password must be at least 6 characters'); return; }
    clearMessages();
    setLoading(true);
    try {
      await invoke('auth_register', {
        username: regNick.trim(),
        email: regEmail.trim() || '',
        password: regPass,
      });
      setVerifyNick(regNick.trim());
      setSuccess(`Account created! Check ${regEmail || 'your email'} for a 6-digit code.`);
      go('verify');
    } catch (err: unknown) {
      setError(typeof err === 'string' ? err : (err as Error)?.message ?? 'Registration failed');
    } finally {
      setLoading(false);
    }
  };

  const handleVerify = async (e: React.FormEvent) => {
    e.preventDefault();
    if (otp.replace(/\D/g, '').length < 6) { setError('Enter all 6 digits'); return; }
    clearMessages();
    setLoading(true);
    try {
      await invoke('auth_verify_email', { username: verifyNick, otp: otp.replace(/\D/g, '') });
      setSuccess('Email verified! You can now sign in.');
      setLoginNick(verifyNick);
      go('login');
    } catch (err: unknown) {
      setError(typeof err === 'string' ? err : (err as Error)?.message ?? 'Verification failed');
    } finally {
      setLoading(false);
    }
  };

  const handleResendOtp = async () => {
    clearMessages();
    try {
      await invoke('auth_resend_otp', { username: verifyNick });
      setSuccess('New code sent!');
    } catch (err: unknown) {
      setError(typeof err === 'string' ? err : (err as Error)?.message ?? 'Could not resend code');
    }
  };

  const handleForgot = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!forgotNick.trim() || !forgotEmail.trim()) return;
    clearMessages();
    setLoading(true);
    try {
      await invoke('auth_forgot_password', { nickname: forgotNick.trim(), email: forgotEmail.trim() });
      setResetNick(forgotNick.trim());
      go('sent');
    } catch (err: unknown) {
      setError((err as Error)?.message ?? 'Request failed');
    } finally {
      setLoading(false);
    }
  };

  const handleReset = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!resetPass || resetPass.length < 6) { setError('Password must be at least 6 characters'); return; }
    if (resetPass !== resetConf) { setError('Passwords do not match'); return; }
    clearMessages();
    setLoading(true);
    try {
      await invoke('auth_reset_password', {
        nickname: resetNick,
        token: resetToken.trim(),
        password: resetPass,
        passwordConfirmation: resetConf,
      });
      setSuccess('Password reset! You can now sign in.');
      setLoginNick(resetNick);
      go('login');
    } catch (err: unknown) {
      setError((err as Error)?.message ?? 'Reset failed');
    } finally {
      setLoading(false);
    }
  };

  const pwStrength = passwordStrength(view === 'register' ? regPass : resetPass);

  // ─── Render ──────────────────────────────────────────────────────────────────
  return (
    <div className="auth-wrap">
      <div className="auth-card" key={view}>

        {/* ── Logo ── */}
        <div className="auth-logo">
          <div className="auth-logo-mark">P</div>
          <span className="auth-logo-name">PRZMA</span>
        </div>

        {/* ── Messages ── */}
        {error   && <div className="auth-msg error">{error}</div>}
        {success && <div className="auth-msg ok">{success}</div>}

        {/* ══════════ LOGIN ══════════ */}
        {view === 'login' && (
          <>
            <div className="auth-tabs">
              <button className="auth-tab active">Sign in</button>
              <button className="auth-tab" onClick={() => go('register')}>Create account</button>
            </div>

            <form onSubmit={handleLogin} className="auth-form">
              <div className="auth-field">
                <label className="auth-label">Nickname</label>
                <input
                  className="auth-input"
                  type="text"
                  placeholder="alice"
                  value={loginNick}
                  onChange={e => setLoginNick(e.target.value)}
                  autoFocus
                  autoComplete="username"
                />
              </div>

              <div className="auth-field">
                <label className="auth-label">Password</label>
                <div className="auth-input-wrap">
                  <input
                    className="auth-input"
                    type={showPass ? 'text' : 'password'}
                    placeholder="••••••••"
                    value={loginPass}
                    onChange={e => setLoginPass(e.target.value)}
                    autoComplete="current-password"
                  />
                  <button type="button" className="eye-btn" onClick={() => setShowPass(s => !s)}
                    title={showPass ? 'Hide' : 'Show'}>
                    <Icon name={showPass ? 'eye-slash' : 'eye'} size={16} />
                  </button>
                </div>
              </div>

              <button className="auth-submit" type="submit" disabled={loading || !loginNick.trim() || !loginPass}>
                {loading ? <span className="btn-spinner" /> : null}
                {loading ? 'Signing in…' : 'Sign in'}
              </button>
            </form>

            <button className="link-btn mt-8" onClick={() => go('forgot')}>Forgot password?</button>
          </>
        )}

        {/* ══════════ REGISTER ══════════ */}
        {view === 'register' && (
          <>
            <div className="auth-tabs">
              <button className="auth-tab" onClick={() => go('login')}>Sign in</button>
              <button className="auth-tab active">Create account</button>
            </div>

            <form onSubmit={handleRegister} className="auth-form">
              <div className="auth-field">
                <label className="auth-label">Nickname <span className="auth-req">*</span></label>
                <input
                  className="auth-input"
                  type="text"
                  placeholder="alice"
                  value={regNick}
                  onChange={e => setRegNick(e.target.value)}
                  autoFocus
                  autoComplete="username"
                />
              </div>

              <div className="auth-field">
                <label className="auth-label">Email</label>
                <input
                  className="auth-input"
                  type="email"
                  placeholder="you@example.com"
                  value={regEmail}
                  onChange={e => setRegEmail(e.target.value)}
                  autoComplete="email"
                />
                <span className="auth-hint">Used for verification codes.</span>
              </div>

              <div className="auth-field">
                <label className="auth-label">Password <span className="auth-req">*</span></label>
                <div className="auth-input-wrap">
                  <input
                    className="auth-input"
                    type={showPass ? 'text' : 'password'}
                    placeholder="min 6 characters"
                    value={regPass}
                    onChange={e => setRegPass(e.target.value)}
                    autoComplete="new-password"
                  />
                  <button type="button" className="eye-btn" onClick={() => setShowPass(s => !s)}
                    title={showPass ? 'Hide' : 'Show'}>
                    <Icon name={showPass ? 'eye-slash' : 'eye'} size={16} />
                  </button>
                </div>
                {regPass && (
                  <div className="pw-strength-row">
                    <div className="pw-strength-bar">
                      {[1,2,3,4,5].map(i => (
                        <div key={i} className="pw-seg" style={{
                          background: i <= pwStrength.score ? pwStrength.color : undefined
                        }} />
                      ))}
                    </div>
                    <span className="pw-label" style={{ color: pwStrength.color }}>{pwStrength.label}</span>
                  </div>
                )}
              </div>

              <button
                className="auth-submit"
                type="submit"
                disabled={loading || !regNick.trim() || !regPass}
              >
                {loading ? <span className="btn-spinner" /> : null}
                {loading ? 'Creating account…' : 'Create account'}
              </button>
            </form>
          </>
        )}

        {/* ══════════ VERIFY OTP ══════════ */}
        {view === 'verify' && (
          <>
            <div className="auth-step-header">
              <div className="auth-step-icon">📬</div>
              <h2 className="auth-step-title">Check your email</h2>
              <p className="auth-step-sub">
                We sent a 6-digit code to your email address.
                Enter it below to verify your account.
              </p>
            </div>

            <form onSubmit={handleVerify} className="auth-form">
              <OtpInput value={otp} onChange={setOtp} disabled={loading} />

              <button
                className="auth-submit"
                type="submit"
                disabled={loading || otp.replace(/\D/g, '').length < 6}
              >
                {loading ? <span className="btn-spinner" /> : null}
                {loading ? 'Verifying…' : 'Verify email'}
              </button>
            </form>

            <ResendTimer onResend={handleResendOtp} disabled={loading} />
            <button className="link-btn mt-4" onClick={() => go('login')}>← Back to sign in</button>
          </>
        )}

        {/* ══════════ FORGOT PASSWORD ══════════ */}
        {view === 'forgot' && (
          <>
            <div className="auth-step-header">
              <div className="auth-step-icon">🔑</div>
              <h2 className="auth-step-title">Reset password</h2>
              <p className="auth-step-sub">Enter your nickname and email and we'll send a reset link.</p>
            </div>

            <form onSubmit={handleForgot} className="auth-form">
              <div className="auth-field">
                <label className="auth-label">Nickname</label>
                <input
                  className="auth-input"
                  type="text"
                  placeholder="alice"
                  value={forgotNick}
                  onChange={e => setForgotNick(e.target.value)}
                  autoFocus
                />
              </div>
              <div className="auth-field">
                <label className="auth-label">Email</label>
                <input
                  className="auth-input"
                  type="email"
                  placeholder="you@example.com"
                  value={forgotEmail}
                  onChange={e => setForgotEmail(e.target.value)}
                />
              </div>
              <button
                className="auth-submit"
                type="submit"
                disabled={loading || !forgotNick.trim() || !forgotEmail.trim()}
              >
                {loading ? <span className="btn-spinner" /> : null}
                {loading ? 'Sending…' : 'Send reset link'}
              </button>
            </form>

            <button className="link-btn mt-8" onClick={() => go('login')}>← Back to sign in</button>
          </>
        )}

        {/* ══════════ SENT CONFIRMATION ══════════ */}
        {view === 'sent' && (
          <div className="auth-sent">
            <div className="auth-sent-icon">✅</div>
            <h2 className="auth-step-title">Check your email</h2>
            <p className="auth-step-sub">
              If that account exists, a reset link has been sent.
              It expires in 15 minutes.
            </p>
            <button className="auth-submit mt-16" onClick={() => go('reset')}>
              I have a reset token →
            </button>
            <button className="link-btn mt-8" onClick={() => go('login')}>← Back to sign in</button>
          </div>
        )}

        {/* ══════════ RESET PASSWORD ══════════ */}
        {view === 'reset' && (
          <>
            <div className="auth-step-header">
              <div className="auth-step-icon">🔒</div>
              <h2 className="auth-step-title">New password</h2>
              <p className="auth-step-sub">Paste the reset token from your email and choose a new password.</p>
            </div>

            <form onSubmit={handleReset} className="auth-form">
              <div className="auth-field">
                <label className="auth-label">Nickname</label>
                <input
                  className="auth-input"
                  type="text"
                  placeholder="alice"
                  value={resetNick}
                  onChange={e => setResetNick(e.target.value)}
                />
              </div>
              <div className="auth-field">
                <label className="auth-label">Reset token</label>
                <input
                  className="auth-input auth-input-mono"
                  type="text"
                  placeholder="Paste token from email"
                  value={resetToken}
                  onChange={e => setResetToken(e.target.value)}
                />
              </div>
              <div className="auth-field">
                <label className="auth-label">New password</label>
                <div className="auth-input-wrap">
                  <input
                    className="auth-input"
                    type={showPass ? 'text' : 'password'}
                    placeholder="min 6 characters"
                    value={resetPass}
                    onChange={e => setResetPass(e.target.value)}
                  />
                  <button type="button" className="eye-btn" onClick={() => setShowPass(s => !s)}
                    title={showPass ? 'Hide' : 'Show'}>
                    <Icon name={showPass ? 'eye-slash' : 'eye'} size={16} />
                  </button>
                </div>
                {resetPass && (
                  <div className="pw-strength-row">
                    <div className="pw-strength-bar">
                      {[1,2,3,4,5].map(i => (
                        <div key={i} className="pw-seg" style={{
                          background: i <= pwStrength.score ? pwStrength.color : undefined
                        }} />
                      ))}
                    </div>
                    <span className="pw-label" style={{ color: pwStrength.color }}>{pwStrength.label}</span>
                  </div>
                )}
              </div>
              <div className="auth-field">
                <label className="auth-label">Confirm password</label>
                <input
                  className="auth-input"
                  type="password"
                  placeholder="••••••••"
                  value={resetConf}
                  onChange={e => setResetConf(e.target.value)}
                />
                {resetConf && resetPass !== resetConf && (
                  <span className="auth-hint" style={{ color: 'var(--red)' }}>Passwords don't match</span>
                )}
              </div>

              <button
                className="auth-submit"
                type="submit"
                disabled={loading || !resetToken.trim() || !resetPass || resetPass !== resetConf}
              >
                {loading ? <span className="btn-spinner" /> : null}
                {loading ? 'Resetting…' : 'Reset password'}
              </button>
            </form>

            <button className="link-btn mt-8" onClick={() => go('login')}>← Back to sign in</button>
          </>
        )}
      </div>
    </div>
  );
}

'use client';

import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import type { AuthSession } from '@/lib/auth';
import { initKeycloak, loginWithKeycloak, logoutWithKeycloak, ensureFreshToken } from '@/lib/keycloak-auth';
import { completeRegistrationIfNeeded } from '@/lib/registration-api';
import { registerAccount, signInWithPassword } from '@/lib/app-auth';
import { lockVault } from '@/lib/pzdb/vault-lock';
import { clearSessionEndNotice, onSessionEnded, rememberSessionEnd } from '@/lib/backend/session-end';
import { endCurrentSession } from '@/lib/backend/security';

/**
 * Shared auth state, extracted from the old single-file app shell (src/app/page.tsx)
 * so every real route (/vault, /notes, /circles, ...) can read the session and
 * `did` without prop-drilling through a tab switcher — a route-based app needs
 * this to live above the router, not inside one page component.
 *
 * BACK to keycloak-js's redirect flow (reverted off auth.ts's ROPC, which was
 * itself only a temporary stand-in while Keycloak was on plain HTTP — see
 * keycloak-auth.ts's header for the full timeline). No localStorage read/write
 * happens here anymore: keycloak-js manages the actual session (via its own
 * silent-SSO iframe check on init), this context just mirrors that state into
 * React. `login()` redirects the browser rather than returning synchronously.
 */

interface AuthContextValue {
  session: AuthSession | null;
  sessionLoaded: boolean;
  login: () => void;
  /** The app's own forms (see lib/auth-mode.ts). Both throw with a message to show. */
  signIn: (username: string, password: string) => Promise<void>;
  /** Resolves with a message to show when the person must do something first (confirm an email). */
  register: (account: Parameters<typeof registerAccount>[0], check: Parameters<typeof registerAccount>[1]) => Promise<string | void>;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

const TOKEN_REFRESH_INTERVAL_MS = 30_000;

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<AuthSession | null>(null);
  const [sessionLoaded, setSessionLoaded] = useState(false);
  const initedRef = useRef(false);
  /** Set once signing out has begun, so refusals that follow are not reported as a surprise. */
  const leavingRef = useRef(false);

  // The backend ended this sign-in (device limit, signed out elsewhere, expired):
  // sign out of Keycloak too, or every later request would be refused the same way.
  useEffect(
    () =>
      onSessionEnded((reason) => {
        if (leavingRef.current) return;
        leavingRef.current = true;
        lockVault();
        rememberSessionEnd(reason);
        setSession(null);
        logoutWithKeycloak();
      }),
    []
  );

  useEffect(() => {
    if (initedRef.current) return; // keycloak-js's own init() throws if called twice
    initedRef.current = true;

    initKeycloak()
      .then((s) => {
        setSession(s);
        if (s) {
          completeRegistrationIfNeeded(s).catch((err) => {
            console.warn('AuthProvider: registration/complete failed', err);
          });
        }
      })
      .catch((err) => {
        console.warn('AuthProvider: keycloak init failed', err);
        setSession(null);
      })
      .finally(() => setSessionLoaded(true));
  }, []);

  // Keep the token fresh on any page the user leaves open a while — keycloak-js
  // does not refresh on its own without being asked (see ensureFreshToken).
  useEffect(() => {
    if (!session) return;
    const interval = setInterval(() => {
      void ensureFreshToken().then((refreshed) => {
        if (!refreshed) {
          console.warn('AuthProvider: session expired, signing out');
          lockVault(); // an ended session must not leave the file key in memory
          setSession(null);
        } else {
          setSession(refreshed);
        }
      });
    }, TOKEN_REFRESH_INTERVAL_MS);
    return () => clearInterval(interval);
  }, [session]);

  const login = () => loginWithKeycloak();

  function started(s: AuthSession) {
    leavingRef.current = false;
    clearSessionEndNotice();
    setSession(s);
    completeRegistrationIfNeeded(s).catch((err) => {
      console.warn('AuthProvider: registration/complete failed', err);
    });
  }

  const signIn = async (username: string, password: string) => {
    const outcome = await signInWithPassword(username, password);
    if ('session' in outcome) started(outcome.session);
  };
  const register = async (account: Parameters<typeof registerAccount>[0], check: Parameters<typeof registerAccount>[1]) => {
    const outcome = await registerAccount(account, check);
    if ('notice' in outcome) return outcome.notice;
    started(outcome.session);
  };

  const logout = async () => {
    if (leavingRef.current) return;
    leavingRef.current = true;
    lockVault(); // forget the file key before anything else
    clearSessionEndNotice();
    if (session) await endCurrentSession(session.token); // free this device's place
    setSession(null);
    logoutWithKeycloak(); // redirects — nothing after this line runs
  };

  return (
    <AuthContext.Provider value={{ session, sessionLoaded, login, signIn, register, logout }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within AuthProvider');
  return ctx;
}

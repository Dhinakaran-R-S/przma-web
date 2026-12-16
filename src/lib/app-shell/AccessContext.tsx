'use client';

/**
 * What the signed-in person's plan and role allow, read from the backend (`myAccess`) once and shared by the
 * header, the menu and the Plans screen. It is read again every few minutes, when the window is used again, and
 * on request (after a plan change), so a change of plan shows at once without signing in again.
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { useAuth } from './AuthContext';
import { getMyAccess } from '@/lib/backend/security';
import { callOperation } from '@/lib/backend/gql';
import type { AccessProfile } from '@/lib/backend/operations.generated';

export const PLAN_LABEL: Record<string, string> = { individual: 'Individual', family: 'Family', business: 'Business' };
/** Accounts made before the plans were renamed still carry the old codes. */
const OLD_PLAN: Record<string, string> = { free: 'individual', basic: 'individual', premium: 'family' };
export const planCode = (code: string | null | undefined): string => (code ? (OLD_PLAN[code] ?? code) : '');
export const planName = (code: string | null | undefined): string => {
  const c = planCode(code);
  return c ? (PLAN_LABEL[c] ?? c.charAt(0).toUpperCase() + c.slice(1)) : '';
};

export interface AccessValue {
  access: AccessProfile | null;
  /** Basic, Premium, Business; empty until the backend has answered. */
  label: string;
  isAdmin: boolean;
  /** True when this plan includes the feature (an unknown plan is treated as allowing everything). */
  has: (feature: string) => boolean;
  /** The name the person chose on the Account page; empty when they have not chosen one. */
  displayName: string;
  /** Shows a new display name straight away (the backend confirms it in the background). */
  showDisplayName: (name: string) => void;
  refresh: () => Promise<void>;
}

const none: AccessValue = { access: null, label: '', isAdmin: false, has: () => true, displayName: '', showDisplayName: () => {}, refresh: async () => {} };
const Context = createContext<AccessValue>(none);
export const useAccess = (): AccessValue => useContext(Context);

export const REFRESH_EVERY_MS = 5 * 60_000;

export function AccessProvider({ children }: { children: React.ReactNode }) {
  const { session } = useAuth();
  const token = session?.token;
  const tokenRef = useRef(token);
  tokenRef.current = token;
  const [access, setAccess] = useState<AccessProfile | null>(null);
  const [displayName, setDisplayName] = useState('');
  const signedIn = !!token;

  const refresh = useCallback(async () => {
    if (!tokenRef.current) return;
    const token = tokenRef.current;
    const [mine, profile] = await Promise.allSettled([getMyAccess(token), callOperation('profile', {}, token)]);
    if (mine.status === 'fulfilled') setAccess(mine.value);
    else console.warn('plan and access could not be read this time:', mine.reason); // everything keeps working; the plan chip just stays as it was
    if (profile.status === 'fulfilled') setDisplayName(profile.value?.displayName?.trim() ?? '');
  }, []);

  useEffect(() => {
    if (!signedIn) {
      setAccess(null);
      setDisplayName('');
      return;
    }
    void refresh();
    const timer = setInterval(() => void refresh(), REFRESH_EVERY_MS);
    const onFocus = () => void refresh();
    window.addEventListener('focus', onFocus);
    return () => {
      clearInterval(timer);
      window.removeEventListener('focus', onFocus);
    };
  }, [signedIn, refresh]);

  const value = useMemo<AccessValue>(
    () => ({
      access,
      label: planName(access?.plan),
      isAdmin: (access?.scopes ?? []).includes('admin:*'),
      has: (feature) => !access?.features || access.features.includes(feature),
      displayName,
      showDisplayName: setDisplayName,
      refresh,
    }),
    [access, displayName, refresh]
  );
  return <Context.Provider value={value}>{children}</Context.Provider>;
}

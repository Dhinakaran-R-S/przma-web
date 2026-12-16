'use client';

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import AuthScreen from '@/components/app-shell/AuthScreen';
import { useAuth } from '@/lib/app-shell/AuthContext';
import { appSignIn } from '@/lib/auth-mode';
import { requestPasswordReset } from '@/lib/app-auth';
import { takeDestination } from '@/lib/app-shell/destination';
import '@/components/app-shell/app.css';

/**
 * Login only, now that the app is real routes under (app)/ instead of tab
 * state living here. A successful (or already-existing) session opens Home
 * (/oli) — or the invite / share link the person came with.
 */
function LoginInner() {
  const { session, sessionLoaded, login, signIn, register } = useAuth();
  const router = useRouter();

  useEffect(() => {
    if (sessionLoaded && session) router.replace(takeDestination() ?? '/oli');
  }, [sessionLoaded, session, router]);

  if (!sessionLoaded || session) return null; // avoid a flash of the login form

  return (
    <div className="oli-app">
      <AuthScreen onSignIn={login} withForms={appSignIn()} onPassword={signIn} onRegister={register} onForgot={requestPasswordReset} />
    </div>
  );
}

export default function LoginPage() {
  return <LoginInner />;
}

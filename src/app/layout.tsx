import localFont from 'next/font/local';
import { AuthProvider } from '@/lib/app-shell/AuthContext';

/** Served from the app itself: no request to a font service, and it works offline. */
const figtree = localFont({
  src: '../fonts/figtree-latin.woff2',
  weight: '300 900',
  variable: '--font-ui',
  display: 'swap',
});

export const metadata = {
  title: 'PRZMA Web',
  description: 'Browser client for PRZMA',
};

/**
 * AuthProvider lives HERE, once, for the whole app — not per-route. It
 * wraps a singleton Keycloak instance (keycloak-auth.ts's module-level
 * `instance`) whose `init()` can only ever be called once; a second
 * AuthProvider mount anywhere below this (e.g. previously in page.tsx AND
 * (app)/layout.tsx separately) re-calls init() on that same instance,
 * which keycloak-js rejects — the caught error then forced session back
 * to null, which is what caused login to bounce straight back to "/"
 * instead of landing on /vault.
 */
export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={figtree.variable}>
      <body>
        <AuthProvider>{children}</AuthProvider>
      </body>
    </html>
  );
}

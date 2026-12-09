'use client';

import VaultContainer from '@/components/vault/VaultContainer';

// Standalone test route, outside the authenticated app shell — kept from the
// original file-by-file integration pass. Uses a fixed placeholder identity
// since there's no login gate on this route; the real, authenticated path is
// the Vault tab inside the main app shell (src/app/page.tsx).
export default function VaultPage() {
  return <VaultContainer did="did:web:standalone-test-route.local" />;
}

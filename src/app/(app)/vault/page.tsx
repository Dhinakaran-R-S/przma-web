'use client';

import VaultContainer from '@/components/vault/VaultContainer';
import { useAuth } from '@/lib/app-shell/AuthContext';

export default function VaultRoute() {
  const { session } = useAuth();
  if (!session) return null;
  return <VaultContainer did={session.did} token={session.token} />;
}

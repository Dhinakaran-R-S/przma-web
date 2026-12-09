'use client';

import CommonsContainer from '@/components/commons/CommonsContainer';
import { useAuth } from '@/lib/app-shell/AuthContext';

export default function CommonsRoute() {
  const { session } = useAuth();
  if (!session) return null;
  return <CommonsContainer did={session.did} token={session.token} />;
}

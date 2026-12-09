'use client';

import PlansScreen from '@/components/plans/PlansScreen';
import { useAuth } from '@/lib/app-shell/AuthContext';

export default function PlansRoute() {
  const { session } = useAuth();
  if (!session) return null;
  return <PlansScreen did={session.did} token={session.token} />;
}

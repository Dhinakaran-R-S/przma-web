'use client';

import ActivityContainer from '@/components/activity/ActivityContainer';
import { useAuth } from '@/lib/app-shell/AuthContext';

export default function ActivityRoute() {
  const { session } = useAuth();
  if (!session) return null;
  return <ActivityContainer did={session.did} token={session.token} />;
}

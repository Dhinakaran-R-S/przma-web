'use client';

import GraphQLCalendarContainer from '@/components/calendar/GraphQLCalendarContainer';
import { useAuth } from '@/lib/app-shell/AuthContext';

export default function CalendarRoute() {
  const { session } = useAuth();
  if (!session) return null;
  return <GraphQLCalendarContainer did={session.did} token={session.token} />;
}

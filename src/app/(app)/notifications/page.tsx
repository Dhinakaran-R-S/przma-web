'use client';

import { useRouter } from 'next/navigation';
import NotificationsContainer from '@/components/notifications/NotificationsContainer';
import { useAuth } from '@/lib/app-shell/AuthContext';

export default function NotificationsRoute() {
  const { session } = useAuth();
  const router = useRouter();
  if (!session) return null;
  return <NotificationsContainer token={session.token} onOpen={(href) => router.push(href)} />;
}

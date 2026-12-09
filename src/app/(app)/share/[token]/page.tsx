'use client';

import { useParams } from 'next/navigation';
import SharedFileView from '@/components/share/SharedFileView';
import { useAuth } from '@/lib/app-shell/AuthContext';

export default function ShareRoute() {
  const { session } = useAuth();
  const token = String(useParams<{ token: string }>()?.token ?? '');
  if (!session || !token) return null;
  return <SharedFileView shareToken={token} token={session.token} />;
}

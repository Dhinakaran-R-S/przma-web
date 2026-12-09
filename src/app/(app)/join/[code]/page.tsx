'use client';

import { useParams } from 'next/navigation';
import JoinCircleView from '@/components/circles/JoinCircleView';
import { useAuth } from '@/lib/app-shell/AuthContext';

export default function JoinRoute() {
  const { session } = useAuth();
  const code = String(useParams<{ code: string }>()?.code ?? '');
  if (!session || !code) return null;
  return <JoinCircleView code={code} token={session.token} />;
}

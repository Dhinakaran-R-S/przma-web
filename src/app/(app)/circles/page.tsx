'use client';

import { Suspense } from 'react';
import { useSearchParams } from 'next/navigation';
import CirclesContainer from '@/components/circles/CirclesContainer';
import { useAuth } from '@/lib/app-shell/AuthContext';

function CirclesScreen() {
  const { session } = useAuth();
  // /circles?circle=<id> opens that circle straight away (the link from a circle chat).
  const openId = useSearchParams().get('circle') ?? undefined;
  if (!session) return null;
  return <CirclesContainer did={session.did} token={session.token} openId={openId} />;
}

export default function CirclesRoute() {
  return (
    <Suspense fallback={null}>
      <CirclesScreen />
    </Suspense>
  );
}

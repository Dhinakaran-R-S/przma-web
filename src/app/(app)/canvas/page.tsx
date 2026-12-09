'use client';

import CanvasContainer from '@/components/canvas/CanvasContainer';
import { useAuth } from '@/lib/app-shell/AuthContext';

export default function CanvasRoute() {
  const { session } = useAuth();
  if (!session) return null;
  return <CanvasContainer did={session.did} token={session.token} />;
}

'use client';

import NotesContainer from '@/components/notes/NotesContainer';
import { useAuth } from '@/lib/app-shell/AuthContext';

export default function NotesRoute() {
  const { session } = useAuth();
  if (!session) return null;
  return <NotesContainer did={session.did} />;
}

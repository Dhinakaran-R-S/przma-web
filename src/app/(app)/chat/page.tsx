'use client';

import { Suspense } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import ChatHub, { toHubView } from '@/components/chat/ChatHub';
import { useAuth } from '@/lib/app-shell/AuthContext';

function ChatScreen() {
  const { session } = useAuth();
  const router = useRouter();
  const params = useSearchParams();
  if (!session) return null;
  return (
    <ChatHub
      did={session.did}
      token={session.token}
      // /chat?view=contacts | privacy
      view={toHubView(params.get('view'))}
      onView={(view) => router.replace(view === 'chats' ? '/chat' : `/chat?view=${view}`)}
      // /chat?with=bob opens a conversation with bob straight away.
      startWith={params.get('with') ?? undefined}
      peopleTab={params.get('tab')}
      onMessage={(who) => router.push(`/chat?with=${encodeURIComponent(who)}`)}
      onOpenCircle={(id) => router.push(`/circles?circle=${encodeURIComponent(id)}`)}
    />
  );
}

export default function ChatRoute() {
  // useSearchParams needs a Suspense boundary so the page can still be prerendered.
  return (
    <Suspense fallback={null}>
      <ChatScreen />
    </Suspense>
  );
}

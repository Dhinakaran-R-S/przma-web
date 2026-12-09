'use client';

import { useRouter } from 'next/navigation';
import CreateScreen from '@/components/app-shell/CreateScreen';

export default function CreateRoute() {
  const router = useRouter();

  const onCreateAction = (key: string) => {
    if (key === 'upload') {
      router.push('/vault');
      return;
    }
    alert(`"${key}" isn't wired up yet in the browser version — needs a real backend connection.`);
  };

  return <CreateScreen onAction={onCreateAction} />;
}

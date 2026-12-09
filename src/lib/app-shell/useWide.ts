'use client';

import { useEffect, useState } from 'react';

/** True on a screen wide enough to show a list and its detail side by side. */
export function useWide(min = 1000): boolean {
  const [wide, setWide] = useState(false);
  useEffect(() => {
    const query = window.matchMedia?.(`(min-width: ${min}px)`);
    if (!query) return;
    const read = () => setWide(query.matches);
    read();
    query.addEventListener('change', read);
    return () => query.removeEventListener('change', read);
  }, [min]);
  return wide;
}

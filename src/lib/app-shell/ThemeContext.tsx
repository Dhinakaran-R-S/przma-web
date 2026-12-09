'use client';

import { createContext, useContext, useState, type ReactNode } from 'react';

/** Shared theme state — layout.tsx owns the actual `.oli-app.dark` class, but
 *  the toggle needs to be reachable from both the header button and the
 *  Settings route, which are different components under different parts of
 *  the tree. A DOM-level toggle from Settings would silently fight React's
 *  next render from the layout; this avoids that by having one source of
 *  truth both read and write. */

interface ThemeContextValue {
  isDark: boolean;
  toggleTheme: () => void;
}

const ThemeContext = createContext<ThemeContextValue | null>(null);

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [isDark, setIsDark] = useState(false);
  return (
    <ThemeContext.Provider value={{ isDark, toggleTheme: () => setIsDark((d) => !d) }}>
      {children}
    </ThemeContext.Provider>
  );
}

export function useTheme(): ThemeContextValue {
  const ctx = useContext(ThemeContext);
  if (!ctx) throw new Error('useTheme must be used within ThemeProvider');
  return ctx;
}

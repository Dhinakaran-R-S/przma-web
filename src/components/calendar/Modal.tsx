'use client';

import { useEffect } from 'react';

/**
 * Generic modal shell for the calendar — replaces the window.prompt()/
 * confirm() chains that previously stood in for real UI. Built on this
 * app's own design tokens (vault.css, loaded globally by the app shell
 * layout), not a new system, so it looks native rather than bolted on.
 */
export default function Modal({
  title,
  onClose,
  children,
}: {
  title: string;
  onClose: () => void;
  children: React.ReactNode;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div className="cal-modal-overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="cal-modal" role="dialog" aria-modal="true" aria-label={title}>
        <div className="cal-modal-head">
          <h3>{title}</h3>
          <button className="cal-modal-close" onClick={onClose} aria-label="Close">
            ✕
          </button>
        </div>
        <div className="cal-modal-body">{children}</div>
      </div>
    </div>
  );
}

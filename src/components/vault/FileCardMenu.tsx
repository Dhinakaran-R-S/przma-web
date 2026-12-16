'use client';

import { useEffect, useRef, useState } from 'react';
import Icon, { type IconName } from '@/components/app-shell/Icon';

// The per-file kebab (⋮) menu — replaces the row of always-visible
// view/share/delete icons that used to repeat on every single file card.
// With a list of files, three icons per row reads as noise the moment
// there's more than a couple of files; a kebab collapses that to one
// glyph per row and moves the choice behind a single, deliberate click —
// the same pattern WhatsApp/Files apps use for per-item actions.
//
// Copied unchanged from przma-files-desktop/ui/mobile/FileCardMenu.tsx —
// this component never touched Tauri, purely presentational.

export interface FileCardMenuAction {
  label: string;
  icon: IconName;
  onClick: () => void;
  danger?: boolean;
}

export default function FileCardMenu({ actions }: { actions: FileCardMenuAction[] }) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDocPointer = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', onDocPointer);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDocPointer);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  return (
    <div className="file-kebab" ref={rootRef}>
      <button
        type="button"
        className="file-kebab-btn"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label="File actions"
        onClick={(e) => { e.stopPropagation(); setOpen((o) => !o); }}
      >
        ⋮
      </button>
      {open && (
        <div className="file-kebab-menu" role="menu">
          {actions.map((a) => (
            <button
              key={a.label}
              type="button"
              role="menuitem"
              className={`file-kebab-item${a.danger ? ' danger' : ''}`}
              onClick={(e) => { e.stopPropagation(); setOpen(false); a.onClick(); }}
            >
              <span className="file-kebab-icon" aria-hidden="true"><Icon name={a.icon} size={16} strokeWidth={1.8} /></span>
              {a.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

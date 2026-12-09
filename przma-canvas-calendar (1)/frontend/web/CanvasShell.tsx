// Mode switcher shell for the PRZMA multi-mode data canvas — React
// port of the earlier Svelte version, chosen for React Native
// code-sharing (see ARCHITECTURE.md section 1a) and because the AI
// mode's TFLite runner needs a real component lifecycle to manage
// model loading/disposal, which this and AIMode.tsx now do via
// useEffect.
//
// ActivityFeed is mounted once here, not per-mode, so the canvas shows
// one unified cross-mode activity stream regardless of which mode tab
// is active.
import { useState } from 'react';
import VaultMode from './modes/VaultMode';
import FilesMode from './modes/FilesMode';
import ChatMode from './modes/ChatMode';
import CalendarMode from './modes/CalendarMode';
import AIMode from './modes/AIMode';
import StudioMode from './modes/StudioMode';
import ActivityFeed from './ActivityFeed';
import './styles/canvas.css';

const MODE_COMPONENTS: Record<string, React.ComponentType<{ circleId: string }>> = {
  vault: VaultMode,
  files: FilesMode,
  chat: ChatMode,
  calendar: CalendarMode,
  ai: AIMode,
  // StudioMode embeds a Phoenix LiveView screen via an iframe (see
  // LiveViewEmbed.tsx and ARCHITECTURE.md section 12) — the other five
  // modes here are pure React/GraphQL.
  studio: StudioMode,
};

export interface CanvasShellProps {
  activeModes?: string[];
  circleId: string;
}

export default function CanvasShell({ activeModes = ['calendar'], circleId }: CanvasShellProps) {
  const [currentMode, setCurrentMode] = useState(activeModes[0] ?? 'calendar');
  const ModeComponent = MODE_COMPONENTS[currentMode];

  return (
    <div className="canvas-shell">
      <nav className="mode-switcher">
        {activeModes.map((mode) => (
          <button
            key={mode}
            className={mode === currentMode ? 'active' : undefined}
            onClick={() => setCurrentMode(mode)}
          >
            {mode}
          </button>
        ))}
      </nav>

      <div className="canvas-body">
        <div className="mode-surface">{ModeComponent ? <ModeComponent circleId={circleId} /> : null}</div>
        <ActivityFeed circleId={circleId} />
      </div>
    </div>
  );
}

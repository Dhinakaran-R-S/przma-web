// The canvas-wide activity feed — one component, mounted once in
// CanvasShell (not per-mode), showing what's happened across ALL modes
// for the current circle. Uses the shared useCanvasActivities hook
// from core/, which has no DOM dependency — this component is the
// thin, web-specific rendering layer on top of it.
import { useCanvasActivities } from '../core/hooks/useCanvasActivity';

const MODE_LABEL: Record<string, string> = {
  VAULT: 'Vault',
  FILES: 'Files',
  CHAT: 'Chat',
  CALENDAR: 'Calendar',
  AI: 'AI',
  STUDIO: 'Studio',
};

export interface ActivityFeedProps {
  circleId: string;
  modes?: string[];
}

export default function ActivityFeed({ circleId, modes }: ActivityFeedProps) {
  const { activities } = useCanvasActivities(circleId, modes);

  return (
    <aside className="activity-feed">
      <h4>Activity</h4>
      <ul>
        {activities.length === 0 && <li className="empty">Nothing yet.</li>}
        {activities.map((activity) => (
          <li key={activity.id}>
            <span className={`mode-tag mode-${activity.mode.toLowerCase()}`}>
              {MODE_LABEL[activity.mode] ?? activity.mode}
            </span>
            <span className="summary">{activity.summary ?? `${activity.verb} ${activity.objectType}`}</span>
            <time>{activity.occurredAt}</time>
          </li>
        ))}
      </ul>
    </aside>
  );
}

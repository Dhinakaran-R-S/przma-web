// Calendar mode: schedules broadcasting, meetings, conferencing,
// tasks, data shares, agent jobs, and resource shares, scoped to a
// circle and synced live via useCalendarEvents. Includes the
// data-entry form and per-event activity trail added in the earlier
// (Svelte) draft — same behavior, React rendering.
import { useState } from 'react';
import { useCalendarEvents } from '../../core/hooks/useCalendarEvents';
import { useObjectActivities } from '../../core/hooks/useCanvasActivity';

const EVENT_KINDS = [
  'BROADCAST',
  'MEETING',
  'CONFERENCE',
  'TASK',
  'DATA_SHARE',
  'AGENT_JOB',
  'RESOURCE_SHARE',
];

export default function CalendarMode({ circleId }: { circleId: string }) {
  const { events, createEvent } = useCalendarEvents(circleId);
  const [expandedEventId, setExpandedEventId] = useState<string | null>(null);

  const [form, setForm] = useState({
    kind: 'MEETING',
    title: '',
    startsAt: '',
    endsAt: '',
    tags: '',
  });
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!form.title.trim() || !form.startsAt) {
      setSubmitError('Title and start time are required.');
      return;
    }

    setSubmitting(true);
    setSubmitError(null);

    const input = {
      kind: form.kind,
      title: form.title.trim(),
      startsAt: new Date(form.startsAt).toISOString(),
      endsAt: form.endsAt ? new Date(form.endsAt).toISOString() : null,
      circleId,
      tags: form.tags
        .split(',')
        .map((t) => t.trim())
        .filter(Boolean),
    };

    try {
      await createEvent(input);
      setForm({ kind: 'MEETING', title: '', startsAt: '', endsAt: '', tags: '' });
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : 'Failed to create event.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="calendar-mode">
      <section className="event-list">
        {events.map((event) => (
          <EventRow
            key={event.id}
            event={event}
            expanded={expandedEventId === event.id}
            onToggle={() => setExpandedEventId(expandedEventId === event.id ? null : event.id)}
          />
        ))}
      </section>

      <form className="event-form" onSubmit={handleSubmit}>
        <h3>Schedule an event</h3>

        <label>
          Kind
          <select value={form.kind} onChange={(e) => setForm({ ...form, kind: e.target.value })}>
            {EVENT_KINDS.map((kind) => (
              <option key={kind} value={kind}>
                {kind}
              </option>
            ))}
          </select>
        </label>

        <label>
          Title
          <input
            type="text"
            value={form.title}
            onChange={(e) => setForm({ ...form, title: e.target.value })}
            placeholder="Q3 planning meeting"
            required
          />
        </label>

        <label>
          Starts at
          <input
            type="datetime-local"
            value={form.startsAt}
            onChange={(e) => setForm({ ...form, startsAt: e.target.value })}
            required
          />
        </label>

        <label>
          Ends at
          <input
            type="datetime-local"
            value={form.endsAt}
            onChange={(e) => setForm({ ...form, endsAt: e.target.value })}
          />
        </label>

        <label>
          Tags (comma-separated, e.g. 7P labels)
          <input
            type="text"
            value={form.tags}
            onChange={(e) => setForm({ ...form, tags: e.target.value })}
            placeholder="healing_habits, growth"
          />
        </label>

        {submitError && <p className="form-error">{submitError}</p>}

        <button type="submit" disabled={submitting}>
          {submitting ? 'Scheduling…' : 'Schedule'}
        </button>
      </form>
    </div>
  );
}

function EventRow({
  event,
  expanded,
  onToggle,
}: {
  event: { id: string; title: string; kind: string; status: string; startsAt: string };
  expanded: boolean;
  onToggle: () => void;
}) {
  const { activities } = useObjectActivities('CalendarEvent', expanded ? event.id : null);

  return (
    <div className={`calendar-event kind-${event.kind.toLowerCase()}`}>
      <div className="event-row" onClick={onToggle}>
        <strong>{event.title}</strong>
        <span>
          {event.kind} · {event.status}
        </span>
        <time>{event.startsAt}</time>
      </div>

      {expanded && (
        <ul className="activity-trail">
          {activities.length === 0 && <li className="empty">No activity recorded yet.</li>}
          {activities.map((activity) => (
            <li key={activity.id}>
              {activity.summary ?? activity.verb} — {activity.occurredAt}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

// Studio mode was already a valid value in both the Ash `mode` enum
// on Przma.Canvas.Activity and the GraphQL `CanvasMode` enum, but had
// no frontend component until now — this fills that gap, and doubles
// as the worked example for embedding a Phoenix LiveView backend app
// on the canvas (per your "front canvas should also able to display
// the data from liveview apps from back end" request).
//
// PRZMA Studio is believed to be built partly on BeaconCMS, which is
// LiveView-based — verify the actual mount path for the Studio screen
// you want to surface here before using this in anything real; the
// path below is a placeholder.
//
// This demonstrates BOTH LiveView interop paths together, since they
// answer different questions:
//   1. UI embedding (LiveViewEmbed): shows the actual interactive
//      Studio screen, pixel-for-pixel, inside the canvas.
//   2. Data integration (the shared activity stream): so Studio's own
//      actions show up in ActivityFeed and per-object history the same
//      way calendar/AI/etc. activities do. This only happens if the
//      embedded LiveView's own backend code calls
//      `PrzmaWeb.CanvasActivity.record/1` from its `handle_event`/
//      `handle_info` callbacks — the iframe alone does NOT give this
//      React app any visibility into what happens inside it. See
//      ARCHITECTURE.md section 12 for the LiveView-side code example.
import LiveViewEmbed from '../LiveViewEmbed';
import { useObjectActivities } from '../../core/hooks/useCanvasActivity';

// Replace with the real route for the Studio/BeaconCMS screen you want
// to embed, and make sure that route's plug pipeline sets
// frame-ancestors/X-Frame-Options to allow the canvas's origin — see
// the caveats in LiveViewEmbed.tsx.
const STUDIO_LIVEVIEW_URL = '/studio/embed';

export default function StudioMode({ circleId }: { circleId: string }) {
  // Once the embedded Studio LiveView is calling
  // PrzmaWeb.CanvasActivity.record/1 with object_type: "StudioProject"
  // (or whatever entity it's editing) and that entity's id, this shows
  // that entity's activity trail the same way CalendarMode's EventRow
  // does for calendar events. Swap in a real object id once Studio
  // exposes one — this is a placeholder id so the hook has something
  // to query without crashing.
  const { activities } = useObjectActivities('StudioProject', circleId);

  return (
    <div className="studio-mode">
      <h3>Studio</h3>
      <LiveViewEmbed src={STUDIO_LIVEVIEW_URL} title="PRZMA Studio" />

      {activities.length > 0 && (
        <div className="studio-activity-trail">
          <h4>Recent Studio activity</h4>
          <ul>
            {activities.map((activity) => (
              <li key={activity.id}>{activity.summary}</li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

// Embeds an existing Phoenix LiveView screen from PRZMA's backend
// directly inside the React canvas, via an iframe.
//
// This is one of TWO complementary paths for surfacing LiveView-backed
// backend apps (e.g. JODHI Navigate OS, or PRZMA Studio's BeaconCMS
// screens) on the canvas — see ARCHITECTURE.md section 12 for the full
// writeup. The other path is data-integration: the LiveView calls
// `PrzmaWeb.CanvasActivity.record/1` directly so its events show up in
// the canvas's existing GraphQL/ActivityFeed stream, no iframe needed.
// This component is for the case where you actually want the LiveView's
// own interactive UI rendered on the canvas, not just its activity log.
//
// Important caveats, verify all of these against your actual PRZMA
// deployment before relying on this:
//
// 1. Same-origin vs cross-origin: if the LiveView is served from the
//    same Phoenix app/origin as the React canvas host page, this is a
//    same-origin iframe and cookie-based LiveView session auth works
//    as-is. If the LiveView is served from a different origin (a
//    separate PRZMA service), you'll need either (a) a reverse proxy
//    so it's same-origin from the browser's perspective, or (b) a
//    signed short-lived token passed as a query param that the LiveView
//    mount validates, since third-party cookies are increasingly
//    blocked by browsers regardless of SameSite settings.
//
// 2. CSP / X-Frame-Options: Phoenix's default `plug :put_secure_browser_headers`
//    typically sets `x-frame-options: SAMEORIGIN` (or an equivalent
//    frame-ancestors CSP directive). An iframe embed will be silently
//    blocked by the browser unless the LiveView route's response
//    explicitly allows framing from the canvas's origin. This usually
//    means a dedicated plug/pipeline for canvas-embeddable LiveView
//    routes that sets `frame-ancestors` instead of leaving the default
//    in place — do NOT loosen this globally across the whole backend.
//    Verify the exact plug/config PRZMA already uses for
//    `put_secure_browser_headers` before changing it.
//
// 3. This component does not and cannot read events out of the embedded
//    LiveView (iframes are isolated by design) — it only displays it.
//    If the canvas needs to react to what happens inside the embedded
//    LiveView (e.g. show it in ActivityFeed, or let other modes respond
//    to it), the LiveView itself needs to call
//    `PrzmaWeb.CanvasActivity.record/1` from its own `handle_event`/
//    `handle_info` callbacks — that's the data-integration path, and
//    StudioMode.tsx below uses both paths together.
//
// 4. Sizing: LiveView content often assumes it owns the full viewport.
//    `height` defaults to a fixed value here since there's no reliable
//    cross-origin-safe way to auto-size an iframe to same-origin
//    content without the embedded page cooperating (e.g. posting its
//    own height via `window.postMessage`, which PRZMA's LiveViews would
//    need to opt into) — verify whether PRZMA's LiveView layouts already
//    do this before assuming they don't.
import { useState } from 'react';

export interface LiveViewEmbedProps {
  /** Full URL (or same-origin path) to the LiveView route to embed. */
  src: string;
  title: string;
  height?: number | string;
  /** Extra sandbox permissions beyond the safe default, if the LiveView needs them (e.g. 'allow-modals'). */
  extraSandbox?: string[];
}

const DEFAULT_SANDBOX = ['allow-same-origin', 'allow-scripts', 'allow-forms', 'allow-popups'];

export default function LiveViewEmbed({ src, title, height = 640, extraSandbox = [] }: LiveViewEmbedProps) {
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);

  const sandbox = Array.from(new Set([...DEFAULT_SANDBOX, ...extraSandbox])).join(' ');

  return (
    <div className="liveview-embed">
      {!loaded && !failed && <p className="liveview-embed-status">Loading live view…</p>}
      {failed && (
        <p className="form-error">
          Could not load this live view. If this is a cross-origin LiveView route, check its
          frame-ancestors/X-Frame-Options configuration — see the comments at the top of
          LiveViewEmbed.tsx.
        </p>
      )}
      <iframe
        src={src}
        title={title}
        // "allow-same-origin" + "allow-scripts" together are required for
        // Phoenix LiveView's websocket-based client JS to run at all;
        // that combination does relax iframe isolation somewhat when
        // src is same-origin with the host page, which is expected and
        // fine for an internal PRZMA-to-PRZMA embed, but reconsider it
        // if src could ever point at a non-PRZMA or lower-trust origin.
        sandbox={sandbox}
        style={{ width: '100%', height, border: 'none', display: loaded ? 'block' : 'none' }}
        onLoad={() => setLoaded(true)}
        onError={() => setFailed(true)}
      />
    </div>
  );
}

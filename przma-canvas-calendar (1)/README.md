# przma-canvas-calendar

Design scaffold for the PRZMA multi-mode data canvas with an integrated
GraphQL-based calendar/scheduling mode, built around a shared
activity-stream backbone. Start with `ARCHITECTURE.md` for the design and
decisions, then `DEVELOPER_GUIDE.md` for step-by-step integration,
local testing, and how to extend this to a new mode.

## Layout

```
schema.graphql                    Full GraphQL SDL (design reference)
ARCHITECTURE.md                   Architecture spec, decisions, verification checklist
DEVELOPER_GUIDE.md                Step-by-step integration, local testing, extension recipe

backend/lib/przma/canvas.ex               Ash domain — canvas-wide concerns
backend/lib/przma/canvas/session.ex       CanvasSession (which modes are active, which circle)
backend/lib/przma/canvas/activity.ex      Activity-stream backbone (actor/verb/object/mode, tied to an entity's id)

backend/lib/przma/calendar.ex             Ash domain — calendar-specific resources
backend/lib/przma/calendar/*.ex           Ash resources (Circle, CalendarEvent, ...)
backend/lib/przma/calendar/federation.ex  ActivityPub outbox/inbox/DID integration seam (behaviour, unimplemented by design)

backend/lib/przma_web/schema.ex           Absinthe root schema
backend/lib/przma_web/schema/*.ex         Absinthe object/input types
backend/lib/przma_web/resolvers/*.ex      Resolvers bridging GraphQL <-> Ash (delegate activity writes to canvas_activity.ex)
backend/lib/przma_web/canvas_activity.ex  The ONE shared "write + publish an Activity" function — callable from resolvers AND LiveViews (ARCHITECTURE.md section 12)
backend/lib/przma_web/calendar_presence.ex  Phoenix.Presence — in-platform online/live-collab tracking

frontend/core/                    React + React Native shared layer — NO DOM dependency
  graphql/client.ts                 GraphQL client built on @urql/core
  graphql/calendar.queries.ts       Calendar-specific GraphQL documents
  graphql/canvas.queries.ts         Mode-agnostic activity-template documents
  hooks/useCalendarEvents.ts        Calendar events + live sync + create, as a React hook
  hooks/useCanvasActivity.ts        Cross-mode feed / per-object history / generic record-activity hooks
  yjs/canvasDoc.ts                  Shared CRDT layer across modes
  ai/AIInferenceRunner.ts           Platform-agnostic TFLite inference + curation interface
  ai/tflite.web.ts                  Web implementation (LiteRT.js / @litertjs/core, WebGPU)
  ai/tflite.native.ts               React Native implementation (react-native-fast-tflite) — interface only, not wired into an app yet

frontend/web/                     React DOM rendering layer
  CanvasShell.tsx                    Mode switcher — mounts ActivityFeed once, alongside whichever mode is active
  ActivityFeed.tsx                   Cross-mode live activity feed (works for any mode, not calendar-specific)
  LiveViewEmbed.tsx                  Iframe embed for a Phoenix LiveView screen (ARCHITECTURE.md section 12, path A)
  modes/CalendarMode.tsx             Event list + live sync + data-entry form + per-event activity trail
  modes/AIMode.tsx                   Client-side TFLite inference + data curation, logged to the activity stream
  modes/StudioMode.tsx               LiveView-backed mode: embeds Studio's LiveView UI + shows its activity trail
  modes/VaultMode.tsx, FilesMode.tsx, ChatMode.tsx   Stub placeholders
  styles/canvas.css                  Plain CSS
```

## Status

This is a design scaffold, not a running project — there is no `mix.exs` or
`package.json` here, and the code has not been compiled or executed. It's
meant to be dropped into your existing PRZMA Elixir/Phoenix/Ash backend and
a React web app as a starting point, after you've gone through the
verification checklist at the end of `ARCHITECTURE.md`. The frontend is
React rather than SvelteKit specifically for React Native code-sharing and
the client-side TFLite/LiteRT.js AI-mode work — see `ARCHITECTURE.md`
section 1a.

## Suggested next steps

1. Read `ARCHITECTURE.md` in full, especially section 1a (why React),
   section 4/4a (the activity-stream backbone and cross-mode template),
   section 9a (the AI/TFLite design), section 10 (remaining decisions),
   and section 12 (LiveView interop — embedding LiveView UI on the
   canvas and/or having a LiveView write into the activity stream).
2. Copy `backend/lib/przma/canvas/`, `backend/lib/przma/calendar/`, and
   `backend/lib/przma_web/` into your actual PRZMA backend, add the
   resources to your app's Ash domains list, and generate the AshPostgres
   migrations (including the new `canvas_activities` table).
3. Wire a `:datetime` scalar into the Absinthe schema (not included here).
4. Copy `frontend/core/` and `frontend/web/` into your PRZMA React app
   (see `DEVELOPER_GUIDE.md` section 3 for exact steps), install
   `urql`, `@urql/core`, `graphql-ws`, `yjs`, `y-websocket`,
   `@litertjs/core`, and wire `CanvasShell` into a route.
5. Decide on the agent-job execution hookup before wiring `triggerAgentJob`
   to anything live.
6. Implement `Przma.Calendar.Federation` as a real adapter delegating to
   your existing ActivityPub-style outbox/inbox/DID code (see the
   moduledoc in `backend/lib/przma/calendar/federation.ex`), and configure
   `:przma, :calendar_federation_adapter` before any circle sets
   `federated: true`.
7. Wire a real `.tflite` model and real input preprocessing into
   `modes/AIMode.tsx` (see `DEVELOPER_GUIDE.md` section 3.6) — it currently
   runs on placeholders.
8. When Vault/Files/Chat modes get built, have their resolvers call
   `PrzmaWeb.CanvasActivity.record/1` the way `PrzmaWeb.Resolvers.Calendar`
   does now (or point their UI at the generic `recordActivity` mutation /
   `useRecordActivity` hook before their backend exists) — or build the
   Ash Notifier version first so that happens automatically. See
   `ARCHITECTURE.md` section 4a for the full cross-mode template,
   including the suggested `object_type`/`verb` conventions per mode.
9. Confirm a real embeddable route for PRZMA Studio (or whichever
   LiveView app you point `StudioMode.tsx` at first) and its
   frame-ancestors/X-Frame-Options config before using `studio` in
   `activeModes` for real — see `ARCHITECTURE.md` section 12 and
   `DEVELOPER_GUIDE.md` section 5a.

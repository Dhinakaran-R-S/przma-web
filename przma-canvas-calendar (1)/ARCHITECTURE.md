# PRZMA Multi-Mode Data Canvas + GraphQL Calendar — Architecture Spec

Status: design draft + starter code scaffold. Not yet compiled or run against
a live PRZMA project — see "Verification checklist" at the end before treating
any code here as production-ready.

## 1. What this covers

Two pieces designed as one integrated system, per your direction:

1. **Multi-mode data canvas** — a single-page surface where Vault, Files,
   AI/Chat, and Calendar are modes on the same canvas (not separate apps),
   sharing state in real time, built around a shared activity-stream
   backbone (section 4) rather than each mode being its own silo.
2. **Calendar mode** — a GraphQL-backed scheduling system for PRZMA users
   covering: broadcasting, meetings, conferencing, task management, data
   sharing, agentic AI processing, and resource sharing — with events shared
   across a user's private, team, and public circle networks (family, team,
   group members).

The calendar is built as *one mode inside the canvas*, not a separate app
bolted on afterward — it reads/writes through the same GraphQL layer,
shares the same Circle-based visibility model as the other modes, and
writes every data entry to the same activity stream every other mode will
use.

## 2. How this fits PRZMA's already-locked architecture

Per ADR-001 (already locked in your PRZMA work):

- **LanceDB** (via Rustler NIF) — primary tier for content/vector data: vault
  items, files, activity-stream payloads. Large agent-job input/output and
  attachments referenced by calendar events should live here, content-
  addressed, and be referenced from PostgreSQL by ref/hash — not stored
  inline in a relational column.
- **PostgreSQL** — shared relational metadata: circles, memberships,
  calendar events, resource-share grants, task assignments, agent-job
  status rows, and now the canvas activity stream itself. This is what the
  Ash resources in `backend/` target (`AshPostgres.DataLayer`).
- **No Turso.io, no CouchDB, no PouchDB** — respected; nothing here
  introduces those.
- **Frontend: React, not SvelteKit** — changed from the first draft. See
  section 1a for why, and section 9 for the resulting `core/` vs `web/`
  split.

## 1a. Why React (and why the frontend changed from Svelte)

The first draft used SvelteKit, inherited from PRZMA's previously stated
"SvelteKit / React Native frontends" without independently weighing
alternatives. Two concrete reasons moved this to React specifically for
the web canvas too:

1. **React Native code-sharing.** With React Native already the mobile
   stack, using React for web as well means the GraphQL client, the
   activity-stream hooks, the Yjs setup, and the AI/curation logic
   (section 9a) can live in one `core/` layer imported by both a web app
   and a future React Native app, rather than maintaining two parallel
   implementations in two different UI paradigms. None of that sharing is
   available between Svelte and React Native.
2. **Client-side TFLite inferencing.** You want AI-mode inference and data
   curation running on-device, matching PRZMA's existing on-device/
   offline-capable design principle. The two real runtimes for that are
   Google's LiteRT.js on web and `react-native-fast-tflite` on React
   Native (section 9a) — both are React-ecosystem-adjacent, and having one
   `AIInferenceRunner` interface implemented once per platform, called
   from shared curation logic, is considerably cleaner when the calling
   UI layer is React on both ends.

Trade-off acknowledged for completeness: Svelte's compiler-based
reactivity binds unusually well to a Yjs-backed canvas with less glue code
than React typically needs, and its bundles are smaller. That's real, but
it's outweighed here by the code-sharing and TFLite-ecosystem arguments
above, especially since neither the GraphQL API nor the Ash resources
change either way — this is purely a `frontend/` decision.

This also extends work you'd already started rather than starting cold:

- PRZMA already has a **7P Purpose & Resilience Calendar** concept (Family/
  Friends/Growth/Training blocks, LiGHT Moments, Circles) — this GraphQL
  calendar is the general-purpose scheduling substrate that feature can sit
  on top of. `EventKind` here is broader (broadcast/meeting/conference/task/
  data_share/agent_job/resource_share) than the 7P practice taxonomy, which
  layers on as `tags` (section 7) rather than a competing schema.
- PRZMA's **Circle** concept here doubles as the audience/visibility layer —
  "private, public circle networks" maps directly onto `CircleVisibility`
  (`private` / `team` / `public`) plus `CircleMembership` roles, rather than
  needing a separate family/team/group data model.
- Your existing "different application data types added to the canvas as
  timestamped events with activity-stream data specs" concept is now a real
  resource (`Przma.Canvas.Activity`, section 4), not just a stated goal —
  every mode's writes are captured that way, starting with Calendar.
- Agentic AI processing jobs (`AgentJob`) are designed to hand off to
  whichever agent runner PRZMA already uses for Oli / domain-Oli variants —
  this schema only tracks scheduling and status, not execution.

This scaffold intentionally does **not** reference AMARA, ZHIP, JODHI, or
other ventures, consistent with keeping PRZMA materials self-contained.

## 3. Data model (Ash resources, PostgreSQL-backed)

Two domains now, split by what's canvas-wide vs. calendar-specific:

**`Przma.Canvas`** — shared by every mode:

| Resource | Purpose |
|---|---|
| `Session` | Which canvas modes are active + which circle a session is scoped to |
| `Activity` | The activity-stream backbone — see section 4 |

**`Przma.Calendar`** — the scheduling substrate:

| Resource | Purpose |
|---|---|
| `Circle` | A private/team/public audience — family, team, or group network |
| `CircleMembership` | User ↔ Circle with a role (owner/admin/member/guest) |
| `CalendarEvent` | The scheduled item itself; `kind` covers all 7 categories requested |
| `ResourceShare` | Grants a circle access to a file/vault item/dataset/link |
| `TaskAssignment` | Per-person status for a `:task`-kind event shared with a circle |
| `AgentJob` | Tracks an agentic AI processing job tied to an event |

Full field-level detail is in the resource files under
`backend/lib/przma/canvas/` and `backend/lib/przma/calendar/`.

## 4. Activity-stream backbone (canvas ↔ event id)

This is the piece the first draft was missing: the canvas wasn't actually
tied to entities by id anywhere, and there was no unified feed — each mode
would have had to be polled separately.

`Przma.Canvas.Activity` (`backend/lib/przma/canvas/activity.ex`) fixes
that. Every row is an actor/verb/object record, ActivityStreams-2.0-shaped
to match what PRZMA already uses elsewhere:

- `actor_id` — who did it
- `verb` — a plain string ("create", "update", "schedule", "share",
  "assign", ...), open-ended on purpose so new modes don't need a migration
- `object_type` + `object_id` — **this is the "tied to an event id" part.**
  For a calendar event, `object_type: "CalendarEvent"` and `object_id` is
  that event's own `id`. Any other mode's entities (a vault item, a shared
  file) plug into the same two columns instead of inventing their own
  history mechanism.
- `circle_id`, `canvas_session_id` — scoping, so the feed can be filtered
  per circle or per open canvas session
- `summary`, `payload`, `occurred_at` — feed-rendering convenience and a
  timestamp

Two read actions cover the two things you'd want to ask it:

- `for_circle_feed(circle_id)` — the canvas's live cross-mode timeline.
- `for_object(object_type, object_id)` — "show me everything that's
  happened to this one event" (exposed as `objectActivities` in GraphQL,
  and rendered as a per-event expandable history in `CalendarMode.tsx`).

**How rows get created (and a real limitation to know about):**
`PrzmaWeb.Resolvers.Calendar.create_event/3` and `update_event/3` now call
a `record_activity/3` helper that writes the `Activity` row and pushes it
live over `Subscription.canvasActivityStreamed(circleId)` via
`Absinthe.Subscription.publish/3`. This is done explicitly in the resolver
rather than as an Ash lifecycle hook (Notifier) — deliberately, because I
can verify plain Elixir function calls but not the exact Ash Notifier DSL
for your pinned version. The real limitation: **every other mode (Vault,
Files, Chat) will need to remember to call the same pattern** when they're
built, since nothing enforces it centrally yet. Moving this to an Ash
`Notifier` on each resource (https://hexdocs.pm/ash/notifiers.html, verify
against your version) once you've confirmed that API is the more robust
long-term fix, so activity logging happens automatically for every
resource rather than per-resolver.

`CalendarEvent` also gained a convenience `has_many :activities` relationship
back to `Activity` (filtered by `object_type == "CalendarEvent"`), though
this uses a less-common Ash "manual relationship" pattern
(`no_attributes?: true, filter: expr(...)`) that I'm less certain of than
the rest of this scaffold — the `for_object` read action is the
verified-simpler fallback if that relationship shape doesn't compile.

### 4a. The cross-mode template

You asked for one GraphQL template all six modes use for their activity,
not something calendar-specific — that's now explicit in three places:

1. **`Activity.mode`** — a closed enum (`vault | files | chat | calendar |
   ai | studio`), separate from the open-ended `object_type` string. This
   is what makes "show me everything" and "show me only AI activity" both
   possible without knowing every object_type a mode might ever use.
2. **One shared write path** — `PrzmaWeb.CanvasActivity.record/1`
   is the single function that writes an `Activity` row and publishes it to
   `canvasActivityStreamed`. `PrzmaWeb.Resolvers.Calendar` calls this
   (it doesn't duplicate the write+publish logic itself) — this is the
   pattern for Vault/Files/Chat/AI/Studio's own resolvers, or a LiveView
   (section 12), to follow once they exist: build an attrs map with your
   `mode`, `object_type`, `object_id`, `circle_id`, etc., and call the
   same function. This lived as `record_activity/1` inside
   `PrzmaWeb.Resolvers.Canvas` originally; it moved to its own module
   (`PrzmaWeb.CanvasActivity`) once a non-GraphQL caller (a LiveView)
   needed to call it too — see section 12.
3. **One generic mutation for modes that don't have server code yet** —
   `Mutation.recordActivity(input: RecordActivityInput!)` lets any
   client-side mode log an activity directly, before that mode has its own
   Ash resources and resolvers. Once a mode's real backend exists, its own
   mutations should call `PrzmaWeb.CanvasActivity.record/1` server-side
   (like Calendar does) instead of the client calling `recordActivity` as a bolt-on
   afterthought — `recordActivity` is the bridge for modes that aren't
   there yet, not the permanent home for calendar-shaped writes.

All three converge on the same three read operations regardless of which
mode produced the data: `canvasActivities(circleId, modes)` for the feed,
`objectActivities(objectType, objectId)` for one entity's history, and
`canvasActivityStreamed(circleId)` to subscribe. `canvasActivities` takes
an optional `modes` filter for server-side narrowing on initial load; the
subscription's topic is per-circle only (not per-circle-per-mode), so mode
filtering on the live stream happens client-side — see the comment on
`canvas_activity_streamed` in `schema.ex`.

**Suggested per-mode conventions** (not enforced anywhere — a documentation
contract, so whoever builds each mode doesn't have to invent this):

| Mode | Example `object_type` values | Example `verb` values |
|---|---|---|
| `calendar` | `CalendarEvent`, `ResourceShare`, `TaskAssignment`, `AgentJob` | create, update, schedule, assign, complete, cancel |
| `vault` | `VaultItem`, `LightMoment` | create, update, tag, delete |
| `files` | `File`, `Folder` | upload, share, rename, delete |
| `chat` | `ChatMessage`, `ChatThread` | send, edit, delete, react |
| `ai` | `AgentJob`, `AgentRun`, `Insight` | trigger, complete, fail |
| `studio` | `StudioDocument`, `StudioAsset` | create, edit, publish, comment |

On the frontend, `ActivityFeed.tsx` (`frontend/web/`) is mounted once in
`CanvasShell.tsx` — not per-mode — so the canvas shows one live,
cross-mode timeline no matter which mode tab is active. It only ever
renders `CanvasActivity` rows, so it works for every mode without
knowing any mode's internals, which is the point of the template.

## 5. GraphQL API

Full SDL: `schema.graphql` at the repo root. Highlights:

- `Query.calendarEvents(circleId, from, to, kind)` — the canvas's calendar
  mode loads its view from this.
- `Query.canvasActivities(circleId, modes)` / `objectActivities(objectType,
  objectId)` — the cross-mode feed (optionally filtered by mode) and the
  per-entity history from section 4.
- `Mutation.createCalendarEvent` / `updateCalendarEvent` /
  `triggerAgentJob` / `shareResource` / `assignTask` — the calendar write
  surface. `Mutation.recordActivity` is the generic, mode-agnostic entry
  point every other mode can use (section 4a).
- `Subscription.calendarUpdated(circleId)` — real-time sync: when anyone in
  a circle creates/updates an event, every connected member's canvas
  updates live. This is the "update their calendar with family, team and
  group members" requirement.
- `Subscription.canvasActivityStreamed(circleId)` — the unified cross-mode
  live feed (one subscription for the whole canvas, not one per mode).
- `Subscription.agentJobStatusChanged` and `canvasSessionUpdated` round out
  real-time behavior for agent jobs and canvas session state.

Backend implementation: `backend/lib/przma_web/schema.ex` (Absinthe root
schema), `schema/calendar_types.ex`, `schema/canvas_types.ex`, and resolvers
in `backend/lib/przma_web/resolvers/`.

## 6. Real-time transport

Locked: Absinthe's default subscription mechanism, backed by Phoenix PubSub,
starting on a local/single-node adapter and migrating to Redis or NATS as
usage grows. Concretely:

- Your Phoenix endpoint already declares (or should declare) a PubSub child,
  conventionally `{Phoenix.PubSub, name: Przma.PubSub}`, and Absinthe
  subscriptions ride on that same server (`config :przma, PrzmaWeb.Endpoint,
  pubsub_server: Przma.PubSub` or equivalent — check your actual endpoint
  config key).
- **I am not fully certain of the exact adapter name Phoenix.PubSub uses
  internally for single-node/local dispatch in the version you'll pin** —
  I believe it is backed by an ETS-based local registry under the hood
  (matching "start with ETS"), but you should verify this against
  https://hexdocs.pm/phoenix_pubsub for your installed version rather than
  taking that as confirmed.
- For Redis: the `phoenix_pubsub_redis` package is the standard way to swap
  the adapter for a Redis-backed one when you need cross-node fan-out. I'm
  reasonably confident this package exists and is the conventional choice,
  but confirm its current maintenance status and exact config keys before
  depending on it.
- For NATS: **I do not have a verified, currently-maintained Phoenix.PubSub
  NATS adapter to point you to.** Please verify independently whether one
  exists and is maintained before committing to it — if not, a custom
  adapter conforming to the `Phoenix.PubSub.Adapter` behaviour would be
  needed, which is a real engineering task, not a config change.
- Either way, none of the calendar/canvas code changes when you swap
  adapters — `PrzmaWeb.Schema`'s `subscription do ... end` block,
  `Absinthe.Subscription.publish/3` calls, and `PrzmaWeb.CalendarPresence`
  all go through whatever PubSub server is configured, so the migration
  from ETS-local to Redis/NATS is infrastructure config, not a schema
  rewrite.

## 7. Two sharing/sync layers, side by side

Per your requirement that this "interoperate with PRZMA's existing
ActivityPub-style inbox/outbox/DID sharing" while "at the same time" staying
"simpler in platform only" for live, online collaboration, this scaffold
keeps those as two independent layers rather than one mechanism trying to
do both jobs:

**Layer 1 — in-platform real-time (always on, every circle).**
`PrzmaWeb.CalendarPresence` (`backend/lib/przma_web/calendar_presence.ex`)
tracks which circle members are online right now, and the
`calendarUpdated` / `canvasActivityStreamed` GraphQL subscriptions push
every create/update to connected clients instantly. This is the "when
users are online and can make changes and share events in real time"
behavior, and it applies to private, team, and public circles alike —
federation status is irrelevant to it.

**Layer 2 — ActivityPub federation (opt-in per circle, `federated: true`).**
`Przma.Calendar.Federation` (`backend/lib/przma/calendar/federation.ex`)
is the hook point for mirroring a federated circle's events through your
existing outbox (so other actors/instances can see them) and for
materializing incoming activities from your inbox as local
`CalendarEvent` rows. **I deliberately did not write actual calls into
your outbox/inbox/DID modules** — I don't have visibility into their real
module or function names, and inventing plausible-looking calls into code
I can't see would mean presenting guessed API syntax as if verified. Instead
`Przma.Calendar.Federation` defines a `@behaviour` contract; you implement
it in a thin adapter module that calls your real federation code, and
configure that adapter. The resolvers already call `Federation.publish/1`
after create/update, which is a no-op for any non-federated circle.

Worth noting: because `Przma.Canvas.Activity` rows are already
actor/verb/object shaped, they're a more natural fit for
`Federation.publish/1` than the raw `CalendarEvent` is — an Activity row
*is* most of an ActivityPub activity already. Not changed in this pass to
avoid coupling two unverified pieces (the Activity backbone and the
federation adapter) together at once, but worth revisiting once the
federation adapter is real.

This split also answers the "public circle networks" language directly: a
`Circle` with `visibility: :public` and `federated: false` is a
PRZMA-internal public space (discoverable/joinable by any PRZMA user, but
not pushed outside PRZMA); the same circle with `federated: true`
additionally federates outward. Private and team circles would not
typically set `federated: true`, though the field doesn't hard-block it —
add a validation in `Przma.Calendar.Circle` if you want to enforce that
private circles can never federate.

## 8. EventKind vs. 7P taxonomy, and the AgentJob table

Locked: `EventKind` (broadcast/meeting/conference/task/data_share/
agent_job/resource_share) stays a separate, broad classification — it is
not merged into or replaced by the 7P practice taxonomy. Instead,
`CalendarEvent.tags` (a plain string array) carries 7P labels like
`"cherish_light_moments"` or `"healing_habits"` as optional metadata on top
of any event, regardless of its `kind`. This keeps the general-purpose
scheduling substrate usable by non-7P features while still letting the 7P
Purpose & Resilience Calendar tag and filter by its own taxonomy.

Locked: `Przma.Calendar.AgentJob` is the first agent job-tracking table in
PRZMA, not a wrapper around existing infrastructure. Because of that, it's
been shaped as a reusable general pattern (`priority`, `attempts`,
`max_attempts`, `error`, `queued_at`) rather than the bare minimum the
calendar needs, on the assumption other PRZMA features doing agent work
later may want the same shape rather than inventing their own. If that's
not the intent, the extra fields are easy to trim.

## 9. Frontend: `core/` (shared) + `web/` (React DOM)

Restructured around the React-Native-sharing rationale in section 1a: a
`frontend/core/` layer with zero DOM dependency, and a `frontend/web/`
layer that's just React-DOM rendering on top of it. When a React Native
canvas app gets built, the expectation is a new `frontend/native/` layer
consuming the same `core/` — likely promoted to its own package (a Yarn/
npm workspace) at that point rather than a relative-import sibling
directory, but not restructured that far ahead of actually needing it.

**`frontend/core/`** — no React DOM, no browser-only API (Yjs's
WebsocketProvider caveat aside, see `yjs/canvasDoc.ts`):

- `graphql/client.ts` — builds the GraphQL client on `@urql/core`
  specifically (not the React-specific `urql` package), so this exact file
  is importable from web and, later, React Native.
- `graphql/calendar.queries.ts`, `graphql/canvas.queries.ts` — plain
  GraphQL document strings; unchanged from the first draft, since these
  never depended on Svelte in the first place.
- `hooks/useCalendarEvents.ts`, `hooks/useCanvasActivity.ts` — React
  hooks (using `urql`'s `useQuery`/`useMutation`/`useSubscription`) that
  only touch `react` + `urql`, not `react-dom` — the actual mechanism that
  makes them reusable from React Native later.
- `yjs/canvasDoc.ts` — the CRDT layer; flagged with a real caveat (not
  fully verified) about whether `y-websocket`'s `WebsocketProvider` works
  unmodified in React Native or needs a different provider there.
- `ai/` — the TFLite inferencing/curation layer; see section 9a.

**`frontend/web/`** — React DOM components, thin rendering layers over
`core/`'s hooks:

- `CanvasShell.tsx` — mode switcher; mounts whichever mode is active
  (`vault` / `files` / `chat` / `calendar` / `ai`) plus `ActivityFeed`
  (mounted once, not per-mode — section 4a).
- `modes/CalendarMode.tsx` — event list + live sync + the data-entry form
  + per-event activity trail, same behavior as the earlier Svelte version.
- `modes/AIMode.tsx` — new; see section 9a.
- `modes/VaultMode.tsx`, `FilesMode.tsx`, `ChatMode.tsx` — stub
  placeholders; wire to PRZMA's existing UIs when integrating, and have
  them write to `Przma.Canvas.Activity` the same way Calendar does once
  they exist for real.
- `ActivityFeed.tsx` — cross-mode activity feed.
- `styles/canvas.css` — plain CSS, no Tailwind/CSS-in-JS assumed.

## 9a. AI mode: client-side TFLite inferencing and curation

Per your requirement that AI-mode inference and data curation run
client-side: this uses two different real runtimes, not one shared one,
because there isn't a cross-platform TFLite runtime to share — only the
*interface* around it is shared.

- **Web**: `core/ai/tflite.web.ts` uses **LiteRT.js**
  (`@litertjs/core`), Google's JavaScript binding that runs `.tflite`
  models directly in the browser via WebGPU. I want to flag explicitly
  that I verified this is current (announced/released 2026) via a live
  search rather than assuming it from training data — this space moved
  fast enough that the older `@tensorflow/tfjs-tflite` WASM path would
  have been the wrong thing to scaffold. Source:
  https://developers.googleblog.com/litertjs-googles-high-performance-web-ai-inference/
  One specific detail I could not confirm from what I fetched: the exact
  import for the `accelerator: webgpu` option shown in Google's example —
  flagged inline in the file.
- **React Native** (not wired into an app yet, since there isn't one):
  `core/ai/tflite.native.ts` uses **react-native-fast-tflite**
  (`mrousavy/react-native-fast-tflite`), a real, actively maintained
  package confirmed the same way. Source:
  https://github.com/mrousavy/react-native-fast-tflite

Both implement the shared `AIInferenceRunner` interface
(`core/ai/AIInferenceRunner.ts`): `loadModel`, `run`, optional `dispose`.
`curate()` in that same file is the platform-agnostic part — run
inference, then apply a caller-supplied decision function to produce a
`CurationResult` (a decision, a confidence, a summary) — and that's what
gets logged to the canvas via `useRecordActivity({mode: 'AI', ...})`, so
AI curation results show up in `ActivityFeed` and in any calendar event's
history exactly like every other mode's activity, with no backend changes
needed (this is what section 4a's generalization was for).

`modes/AIMode.tsx` wires this together end to end as a **working shape,
not a finished feature**: it loads a placeholder model URL
(`/models/placeholder.tflite`) against a placeholder WASM asset directory,
runs inference on a synthetic random input vector, and logs whatever
comes out. None of that is a real model or real input — both need
replacing with your actual `.tflite` model and actual preprocessed signal
(image tensor, audio embedding, sensor reading, whatever the model
expects) before this does anything meaningful. What's real is the
plumbing: model loading lifecycle, the runner interface, and the
curation-to-activity-stream path.

## 10. Remaining decisions

- Should `federated` default to `true` automatically when a circle's
  `visibility` is set to `:public`, or should it always be an explicit,
  separate choice (current scaffold: explicit, no auto-default — see the
  comment in `create_circle/3`)?
- Should `Przma.Calendar.Circle` validate that a `:private` circle can
  never set `federated: true`, or is that left as an operator/UI-level
  guard rather than a data-layer constraint?
- What should `AgentJob.agent_type` values actually be — raw strings (as
  scaffolded) or a constrained enum once you know the concrete set (Oli,
  specific domain-Oli variants, etc.)?
- Do you want to standardize on Oban specifically for executing queued
  `AgentJob` rows, or is that still open too?
- Now that `Przma.Canvas.Activity` exists: should Vault/Files/Chat/AI/
  Studio write to it via per-resolver calls to
  `PrzmaWeb.Resolvers.Canvas.record_activity/1` (matching the calendar's
  current pattern), via the generic `recordActivity` mutation from the
  client side, or should this be the moment to build the Ash `Notifier`
  version so it's automatic for every resource going forward? All three
  are compatible today — this is about which becomes the standard as more
  modes get built, not a blocking decision now.
- The per-mode `object_type`/`verb` conventions in section 4a are
  suggestions, not enforced constraints — worth locking down before
  multiple people build different modes independently, so two modes don't
  pick different verbs for the same kind of action (e.g. "create" vs.
  "add").
- **New from the React/TFLite switch:** when should `frontend/core/` move
  from a sibling directory (imported by relative path) to an actual
  package in a workspace, so a real React Native app can depend on it
  without copy-pasting? Not urgent while there's only a web app, but worth
  deciding before a second consumer shows up.
- What's the actual `.tflite` model for AI mode's first real use case, and
  what preprocessing does its input need? `AIMode.tsx` currently runs
  inference on a synthetic random vector — someone needs to pick a real
  model and write real preprocessing before "AI mode" does anything a
  user would notice.

## 11. Verification checklist (do this before running any of this code)

This code was written to be architecturally coherent and to follow Ash 3.x /
Absinthe conventions as generally documented, but it has **not** been
compiled or run against a real project, and Ash/Absinthe DSL details change
between versions. Before relying on it:

- Confirm the exact Ash resource DSL (`attribute`, `relationships`,
  `actions`, `identities`, `change set_attribute`) against the Ash version
  in your `mix.lock`.
- Confirm the Ash calling convention in resolvers (`Ash.read/1`,
  `Ash.get/2`, `Ash.create/2` vs. resource code-interfaces) against that
  same version — this differs between Ash 2.x and 3.x.
- Confirm the `has_many ... no_attributes?: true, filter: expr(...)`
  manual-relationship pattern on `CalendarEvent.activities` against
  `Ash.Resource.Dsl` for your version; use the `for_object` read action
  directly against `Przma.Canvas.Activity` if it doesn't compile as
  written.
- Confirm Absinthe's `subscription`/`config`/`trigger` block syntax, and
  separately `Absinthe.Subscription.publish/3`'s exact signature (used in
  `record_activity/3` to push new Activity rows), against
  https://hexdocs.pm/absinthe/subscriptions.html for your pinned version.
- Add a real `:datetime` scalar (none is defined in this scaffold).
- Confirm the `@urql/core` + `urql` (React bindings) + `graphql-ws` +
  `yjs`/`y-websocket` APIs against whatever versions you actually install
  — none of this was tested against a running package.json.
- Confirm `@litertjs/core`'s `loadAndCompile` accelerator option (the
  `webgpu` value's import path) and `loadLiteRt`'s expected WASM directory
  shape against current LiteRT.js docs — flagged inline in
  `core/ai/tflite.web.ts` as the one detail I couldn't confirm from what I
  fetched, even though the library itself is confirmed current.
  Everything else in that file follows the code example at
  https://developers.googleblog.com/litertjs-googles-high-performance-web-ai-inference/
  fairly directly.
- Confirm `react-native-fast-tflite`'s exact `loadTensorflowModel`/
  `useTensorflowModel` signatures and GPU delegate option strings against
  https://github.com/mrousavy/react-native-fast-tflite for the version
  you'd install, before wiring `core/ai/tflite.native.ts` into a real RN
  app — it was written from that repo's README example, not run.
- Confirm `Phoenix.Presence`'s `use Phoenix.Presence`/`track/4`/`list/1` API
  and the `pubsub_server` config key against your pinned Phoenix version
  (`backend/lib/przma_web/calendar_presence.ex`).
- Confirm `Ash.Resource.Change.Builtins.atomic_update/2` (used in
  `AgentJob.mark_started` to increment `attempts`) actually exists with
  that name/arity in your pinned Ash version — I am not fully certain of
  it and it's exactly the kind of detail that's changed across Ash
  releases.
- Do not treat the `phoenix_pubsub_redis` package name or any NATS-adapter
  claim in section 6 as confirmed — both are flagged there as needing your
  own verification.
- `Przma.Calendar.Federation` is an unimplemented behaviour by design —
  confirm you (or whoever owns the existing outbox/inbox/DID code) have
  written and configured a real adapter module before `federated: true`
  circles are used in production; until then `Federation.publish/1` will
  raise on a missing `:calendar_federation_adapter` config.
- The `record/1` function in `PrzmaWeb.CanvasActivity` (the shared write
  path used by calendar's resolvers, the generic `recordActivity`
  mutation, and — per section 12 — LiveViews) uses `Logger.warning/1` —
  confirm that's PRZMA's actual logging convention.
- Section 12's `LiveViewEmbed.tsx` sets an iframe `sandbox` attribute and
  assumes the embedded LiveView route's plug pipeline is configured to
  allow framing from the canvas's origin. Confirm the actual
  `frame-ancestors`/`x-frame-options` configuration PRZMA's
  `put_secure_browser_headers` (or equivalent) currently sets, and that
  whatever you change to allow this embed is scoped to specific
  canvas-embeddable routes, not the whole backend.
- Confirm the "optional array argument" filter pattern in
  `Activity.for_circle_feed` (`is_nil(^arg(:modes)) or mode in
  ^arg(:modes)`) against your pinned Ash version — this idiom for
  "argument not provided means don't filter" varies between Ash releases,
  and I'm not fully certain this exact form is correct for yours.
  `Map.put_new_lazy/3` (used in `create_activity/3` and `record_activity/1`
  to default `occurred_at`) is standard Elixir/Erlang, not something that
  needs version-checking.

I flagged each of these inline in the relevant files as well, per your
preference not to have invented API syntax presented as verified.

## 12. LiveView interop: two paths

Your direction: "front canvas should also able to display the data from
liveview apps from back end." PRZMA already has backend apps built on
Phoenix LiveView — JODHI Navigate OS is Elixir/Phoenix/LiveView, and
PRZMA Studio is believed to use BeaconCMS, a LiveView-based CMS (worth
confirming that's still accurate for your current Studio build before
relying on it). The React canvas needs a way to surface what those
LiveView apps are doing. There are two genuinely different questions
hiding in that request, and this scaffold answers both rather than
picking one:

**Path A: UI embedding.** Sometimes you want the canvas to show the
actual interactive LiveView screen, pixel for pixel, not just a
summary of what happened in it. `frontend/web/LiveViewEmbed.tsx` does
this with a plain iframe pointed at the LiveView's route. This is the
right tool when the LiveView's own UI (its forms, its live-updating
widgets, its existing UX) is what you want on the canvas, and you don't
want to reimplement it in React.

**Path B: data integration.** Other times what the canvas actually
needs is for the LiveView's events to show up in the canvas's existing
cross-mode activity stream — next to calendar events, AI curation
results, and everything else in `ActivityFeed` — regardless of whether
its UI is ever embedded. Since `Przma.Canvas.Activity` (section 4) and
the shared write path (originally `record_activity/1` in
`PrzmaWeb.Resolvers.Canvas`, now extracted to `PrzmaWeb.CanvasActivity`,
see below) already don't care whether the caller is a GraphQL resolver
or something else, a LiveView can call the exact same function:

```elixir
defmodule PrzmaWeb.StudioLive do
  use PrzmaWeb, :live_view

  def handle_event("save_project", %{"id" => project_id, "name" => name}, socket) do
    # ... your existing Studio/BeaconCMS save logic here ...

    PrzmaWeb.CanvasActivity.record(%{
      actor_id: socket.assigns.current_user.id,
      mode: :studio,
      verb: "save",
      object_type: "StudioProject",
      object_id: project_id,
      circle_id: socket.assigns.circle_id,
      summary: "Saved Studio project: #{name}"
    })

    {:noreply, socket}
  end
end
```

This is unverified against a real LiveView module (there is no actual
`PrzmaWeb.StudioLive` in this scaffold — it's illustrative), but the
call itself is exactly `PrzmaWeb.CanvasActivity.record/1`'s documented
contract, the same one `PrzmaWeb.Resolvers.Calendar` already uses for
calendar events. Nothing about `Przma.Canvas.Activity` assumes a
GraphQL request is in flight.

**Why the extraction (`PrzmaWeb.CanvasActivity`).** The write-and-publish
logic used to live as `record_activity/1` inside
`PrzmaWeb.Resolvers.Canvas` — fine while every caller was a GraphQL
resolver, but a LiveView reaching into a module named `Resolvers.Canvas`
would have been a layering smell (it implies GraphQL-specific meaning
that isn't actually there). `backend/lib/przma_web/canvas_activity.ex`
now holds that logic as `PrzmaWeb.CanvasActivity.record/1`, with no
GraphQL-specific meaning at all. `PrzmaWeb.Resolvers.Canvas.record_activity/1`
and `PrzmaWeb.Resolvers.Calendar`'s private helper both now delegate to
it, so nothing that already worked changes behavior — this was a pure
refactor, not a design change to how activities get written or
published.

**These two paths are independent and composable.** `StudioMode.tsx`
uses both together: it embeds the Studio LiveView (path A) for the UI,
and separately reads that project's activity trail via
`useObjectActivities` (path B) for the cross-mode history — but path B
only populates if the embedded LiveView is actually calling
`PrzmaWeb.CanvasActivity.record/1` server-side, since an iframe gives
the React app no visibility into what happens inside it (iframes are
isolated by design; this isn't a limitation specific to LiveView). A
mode can use just path A, just path B, or both, depending on whether it
needs the real UI, the activity history, or both.

**What this does not solve**, flagged rather than guessed at:

- Auth/session passthrough into an embedded LiveView — same-origin
  cookie auth "just works" only if the LiveView is actually served from
  the same origin as the canvas host page; cross-origin needs a
  proxy or a signed token, see the caveats in `LiveViewEmbed.tsx`.
- `frame-ancestors`/`X-Frame-Options` — Phoenix's default secure headers
  plug typically blocks framing entirely; some canvas-embeddable
  LiveView routes need their own pipeline that allows it, scoped
  narrowly rather than backend-wide. Confirm PRZMA's current
  `put_secure_browser_headers` (or equivalent) config before changing
  anything.
- Whether JODHI Navigate OS and Studio/BeaconCMS actually expose
  routes suitable for iframe embedding today, or whether that requires
  new dedicated "embed" routes/layouts (the placeholder `/studio/embed`
  path in `StudioMode.tsx` assumes the latter and is not a real route).
- Sizing an embedded LiveView to its content without it cooperating
  (e.g. via `postMessage`) — `LiveViewEmbed` currently uses a fixed
  height.

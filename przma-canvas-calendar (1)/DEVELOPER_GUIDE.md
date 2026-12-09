# PRZMA Canvas + Calendar — Developer & Implementation Guide

`ARCHITECTURE.md` explains *why* this is shaped the way it is. This guide is
the *how*: the concrete steps to get this scaffold running inside your real
PRZMA project, test it, and extend it to a new mode. Read `ARCHITECTURE.md`
first if you haven't — this guide assumes you already know the design
(two domains, the Activity template, the two sharing layers) and just want
to wire it up.

Everything here is still scaffold-quality, not tested against a live
project — every step below that depends on an exact library API repeats
the relevant caveat from `ARCHITECTURE.md`'s verification checklist rather
than assuming it's settled.

---

## 1. Prerequisites — confirm these before you start

- **Elixir / Phoenix / Ash / Ash Postgres / Absinthe** versions actually
  pinned in your PRZMA `mix.lock`. Every resource file in this scaffold
  has a comment flagging which DSL details to verify against your
  specific versions — do that verification pass before copying code in,
  not after something fails to compile.
- **PostgreSQL** reachable from your dev environment (the new
  `canvas_activities` and `canvas_sessions` tables need it, alongside the
  existing calendar tables).
- **Phoenix PubSub** already configured on your endpoint (it almost
  certainly is, if you have LiveView or channels anywhere in PRZMA) —
  confirm the actual name of the configured PubSub server (commonly
  `Przma.PubSub`, but check your `application.ex` supervision tree rather
  than assuming).
- **Node 18+** (or whatever PRZMA's React app already targets) for the
  frontend half.
- Decide, even provisionally, who owns wiring up
  `Przma.Calendar.Federation` — that person needs to know your existing
  outbox/inbox/DID module names, which this scaffold deliberately doesn't
  guess at (see `ARCHITECTURE.md` section 7).

---

## 2. Backend integration

### 2.1 Copy the files in

```
backend/lib/przma/canvas.ex             -> lib/przma/canvas.ex
backend/lib/przma/canvas/               -> lib/przma/canvas/
backend/lib/przma/calendar.ex           -> lib/przma/calendar.ex
backend/lib/przma/calendar/             -> lib/przma/calendar/
backend/lib/przma_web/schema.ex         -> lib/przma_web/schema.ex        (merge, don't overwrite, if you already have one)
backend/lib/przma_web/schema/           -> lib/przma_web/schema/
backend/lib/przma_web/resolvers/        -> lib/przma_web/resolvers/
backend/lib/przma_web/calendar_presence.ex -> lib/przma_web/calendar_presence.ex
```

If PRZMA already has an Absinthe root schema, **merge** `schema.ex`'s
`query`/`mutation`/`subscription` blocks into your existing one rather than
replacing it — this scaffold's schema assumes it's the only one, which
won't be true once it's inside your real app.

### 2.2 Register the new domains

Wherever PRZMA lists its Ash domains for the app (commonly
`config :przma, ash_domains: [...]` in `config/config.exs`, but confirm
against how your existing domains — e.g. whatever domain your
PRESERVE/HOLNN resources live under — are registered), add:

```elixir
config :przma, ash_domains: [
  # ...your existing domains...
  Przma.Canvas,
  Przma.Calendar
]
```

### 2.3 Add the `:datetime` scalar

Nothing in this scaffold defines one — every `DateTime`-typed field in
`schema.graphql` needs a real scalar backing it in Absinthe. If PRZMA's
existing GraphQL API (if any) already has one, reuse it; otherwise add one
via `absinthe_plug`'s common DateTime scalar pattern or a custom
`scalar :datetime do ... end` block, and import it into
`PrzmaWeb.Schema`. Verify against Absinthe's current docs — this is called
out in `ARCHITECTURE.md`'s checklist because I did not want to guess at a
scalar implementation and present it as tested.

### 2.4 Generate and review migrations

With `AshPostgres`, this is typically a `mix` task that introspects your
resources and writes migration files — confirm the exact task name for
your Ash/AshPostgres version (it has been named differently across
releases; check `mix help | grep ash` in your project rather than assuming
a specific string here). Before running it against a real database:

- Read the generated migrations for `circles`, `circle_memberships`,
  `calendar_events`, `resource_shares`, `task_assignments`, `agent_jobs`,
  `canvas_sessions`, and `canvas_activities`.
- Confirm foreign keys landed where expected (`calendar_events.circle_id`,
  `calendar_events.canvas_session_id`, `canvas_activities.circle_id`,
  `canvas_activities.canvas_session_id`).
- Confirm the enum-backed columns (`circles.visibility`,
  `calendar_events.kind`/`status`, `agent_jobs.status`,
  `canvas_activities.mode`) generated the constraint shape you expect —
  Ash/AshPostgres versions differ on whether these become Postgres enum
  types or check constraints on a string column.

### 2.5 Wire real-time transport

- Confirm your endpoint already has a `socket "/socket", ...` (or
  equivalent) mounting `Absinthe.Phoenix.Socket` — if PRZMA doesn't have
  GraphQL subscriptions wired up anywhere yet, this is new plumbing, not
  just dropping in files. See
  https://hexdocs.pm/absinthe_phoenix for the current setup steps for your
  pinned `absinthe_phoenix` version.
- Confirm `PrzmaWeb.Endpoint` is the right module name passed to
  `Absinthe.Subscription.publish/3` in `PrzmaWeb.CanvasActivity.record/1`
  and in the `calendar_updated`/`canvas_session_updated` paths — rename
  if your endpoint module is called something else.
- `PrzmaWeb.CalendarPresence` needs `pubsub_server: Przma.PubSub` to match
  whatever your actual PubSub server is named (2.1 above).

### 2.6 Wire the GraphQL context (current user)

Every resolver in this scaffold reads `%{context: %{current_user: user}}`.
That context has to be populated by whatever plug sits in front of your
Absinthe endpoint — typically something like:

```elixir
def context(conn, _opts) do
  %{current_user: conn.assigns[:current_user]}
end
```

wired via `Absinthe.Plug.put_options/2` or your existing auth plug
pipeline, however PRZMA currently authenticates GraphQL/API requests.
Nothing in this scaffold assumes a specific auth mechanism — plug in
whatever PRZMA already uses.

### 2.7 Configure (or stub) the federation adapter

For local development, before you've written a real adapter, set a stub so
`federated: true` circles don't crash:

```elixir
# config/dev.exs
config :przma, :calendar_federation_adapter, Przma.Calendar.Federation.NoopAdapter
```

```elixir
defmodule Przma.Calendar.Federation.NoopAdapter do
  @behaviour Przma.Calendar.Federation
  @impl true
  def publish_event(_event), do: :ok
  @impl true
  def deliver_incoming(_activity), do: {:error, :not_implemented}
end
```

Replace with a real adapter delegating to your outbox/inbox/DID code
before any circle actually sets `federated: true` in a non-dev
environment.

---

## 3. Frontend integration

The frontend is React, not SvelteKit (see `ARCHITECTURE.md` sections 1a
and 9) — chosen specifically for React Native code-sharing and because
the client-side TFLite runtimes (section 3.6) are React-Native-ecosystem
tools. It's split into `frontend/core/` (no DOM dependency — importable
from a future React Native app unchanged) and `frontend/web/` (React DOM
rendering on top of it).

### 3.1 Install dependencies

```
npm install urql @urql/core graphql-ws yjs y-websocket
npm install @litertjs/core     # web TFLite runtime (AI mode) — see 3.6
```

`urql` is the React-bindings package (`Provider`, `useQuery`,
`useMutation`, `useSubscription`); `@urql/core` is the framework-agnostic
core that `frontend/core/graphql/client.ts` builds the client from —
you need both. Nothing here requires urql/Yjs specifically, they were the
scaffold's representative choice per `ARCHITECTURE.md` section 2.

### 3.2 Copy the files in

```
frontend/core/   -> src/core/     (or wherever your app roots shared code — no DOM dependency, safe to later extract into a workspace package)
frontend/web/    -> src/web/      (or directly into your app's component tree)
```

Adjust the relative import paths (`../../core/...`) in `frontend/web/`'s
files if your actual directory names differ from `core`/`web`.

### 3.3 Wire the urql Provider

Somewhere near your app's root (e.g. a top-level layout):

```tsx
import { Provider } from 'urql';
import { createPrzmaGraphqlClient } from './core/graphql/client';

const client = createPrzmaGraphqlClient({
  httpUrl: import.meta.env.VITE_PRZMA_GRAPHQL_URL ?? 'http://localhost:4000/graphql',
  wsUrl: import.meta.env.VITE_PRZMA_GRAPHQL_WS_URL ?? 'ws://localhost:4000/socket/websocket',
  getAuthHeaders: () => ({
    // Authorization: `Bearer ${yourToken}` — wire to however PRZMA's
    // other API clients authenticate; nothing here assumes a specific
    // auth mechanism.
  }),
});

export function AppRoot({ children }: { children: React.ReactNode }) {
  return <Provider value={client}>{children}</Provider>;
}
```

`import.meta.env` is Vite's convention — swap for `process.env.NEXT_PUBLIC_...`
if you're on Next.js, or whatever your actual React toolchain uses; the
scaffold doesn't assume a specific one (see 3.4).

### 3.4 Environment variables

```
VITE_PRZMA_GRAPHQL_URL       (default http://localhost:4000/graphql)
VITE_PRZMA_GRAPHQL_WS_URL    (default ws://localhost:4000/socket/websocket)
```

(Yjs's WebSocket URL is passed as an argument to `createCanvasDoc(sessionId, wsUrl)`
directly rather than read from env inside `core/yjs/canvasDoc.ts` — pass it
from wherever you call that function.) The `/yjs` endpoint itself is
illustrative — if PRZMA doesn't have a raw WebSocket endpoint for Yjs sync
yet, that's new backend work (a `y-websocket`-compatible server, or an
Elixir Yjs sync implementation), not something this scaffold provides.

### 3.5 Mount the canvas

```tsx
import CanvasShell from './web/CanvasShell';

export function CanvasPage({ circleId }: { circleId: string }) {
  return <CanvasShell activeModes={['calendar', 'vault', 'files', 'chat', 'ai', 'studio']} circleId={circleId} />;
}
```

`studio` renders `StudioMode.tsx`, which embeds a Phoenix LiveView
screen via `LiveViewEmbed.tsx` rather than rendering pure React/GraphQL
UI — see section 5a below and `ARCHITECTURE.md` section 12 before
including it in `activeModes` for real, since it assumes a
`/studio/embed` route that doesn't exist yet.

`circleId` has to come from somewhere real — a default/home circle for
the user, or a route param if the canvas is per-circle. This scaffold
doesn't include circle selection UI.

### 3.6 AI mode: wiring a real TFLite model

`modes/AIMode.tsx` ships pointing at placeholders
(`/models/placeholder.tflite`, a synthetic random input vector) — see
`ARCHITECTURE.md` section 9a for the full design. To make it real:

1. Get an actual `.tflite` model file and host it somewhere your web app
   can fetch it from (a static asset path, a CDN URL).
2. Get the LiteRT.js WASM runtime assets in place — `loadLiteRt(wasmDir)`
   in `core/ai/tflite.web.ts` needs a directory of WASM binaries; check
   `@litertjs/core`'s current install instructions for where those come
   from (bundled with the npm package vs. a separate download) — this
   wasn't fully confirmed when this scaffold was written (see
   `ARCHITECTURE.md`'s verification checklist).
3. Replace `MODEL_URL` and `WASM_DIR` in `AIMode.tsx` with your real
   paths.
4. Replace the synthetic `Float32Array(16)` input in `runCuration()` with
   real preprocessed input matching your model's expected shape (an image
   resized/normalized into a tensor, an audio embedding, etc.) — this is
   inherently model-specific and nothing generic can be provided here.
5. Replace the placeholder `decide` function (confidence > 0.5 →
   keep/discard) with your model's actual output interpretation (e.g.
   argmax over class scores, a regression threshold).

For the eventual React Native app, `core/ai/tflite.native.ts` is the
starting point — it targets `react-native-fast-tflite`, confirmed as a
real, current package, but not wired into any actual RN screens yet since
there isn't an RN app in this scaffold.

### 3.7 Auth on the GraphQL client

Already covered in 3.3's `getAuthHeaders` — also pass equivalent auth into
`graphql-ws`'s `connectionParams` for the WebSocket side if your backend
requires auth on socket connection, not just HTTP requests. Check
`graphql-ws`'s current docs for the exact `connectionParams` shape for
your installed version.

---

## 4. Running and testing locally

### 4.1 Start the backend

```
mix deps.get
mix ecto.migrate   # after 2.4's migrations are generated and reviewed
mix phx.server
```

### 4.2 Manually exercise the API (GraphiQL / Absinthe playground)

If PRZMA's endpoint has `Absinthe.Plug.GraphiQL` mounted in dev (common
default), open it and run through this sequence — it exercises every
piece of the scaffold in order:

```graphql
mutation CreateCircle {
  createCircle(name: "Family", visibility: PRIVATE) {
    id
    name
    federated
  }
}
```

```graphql
mutation ScheduleEvent {
  createCalendarEvent(input: {
    kind: MEETING
    title: "Kickoff"
    startsAt: "2026-09-10T15:00:00Z"
    circleId: "PASTE_CIRCLE_ID"
    tags: ["healing_habits"]
  }) {
    id
    title
    status
  }
}
```

```graphql
query EventsForCircle {
  calendarEvents(circleId: "PASTE_CIRCLE_ID") {
    id
    title
    kind
    tags
  }
}
```

```graphql
query HistoryForEvent {
  objectActivities(objectType: "CalendarEvent", objectId: "PASTE_EVENT_ID") {
    verb
    summary
    occurredAt
  }
}
```

In a second GraphiQL tab (subscriptions need a persistent connection,
which the plain HTTP GraphiQL view may not support depending on your
Absinthe setup — use `Absinthe.Phoenix`'s subscription-aware GraphiQL if
available):

```graphql
subscription WatchCircle {
  canvasActivityStreamed(circleId: "PASTE_CIRCLE_ID") {
    mode
    verb
    summary
    occurredAt
  }
}
```

Then re-run the `ScheduleEvent` mutation from the first tab and confirm
the subscription tab receives it live — that confirms 2.5's PubSub wiring
and the `record_activity/1` → `Absinthe.Subscription.publish/3` path both
actually work end to end.

```graphql
mutation LogVaultActivity {
  recordActivity(input: {
    mode: VAULT
    verb: "create"
    objectType: "VaultItem"
    objectId: "SOME_UUID"
    circleId: "PASTE_CIRCLE_ID"
    summary: "Added a LiGHT Moment"
  }) {
    id
    mode
  }
}
```

That last one confirms the generic, mode-agnostic mutation works even
before a real Vault backend exists.

### 4.3 Suggested test coverage (not included — write these against your project)

- **Ash resource tests**: create/read/update/destroy for each resource in
  isolation, plus the `for_circle_in_range` and `for_circle_feed`/
  `for_object` custom read actions.
- **Resolver tests** (`Absinthe.Test` / running queries through
  `Absinthe.run/3` against `PrzmaWeb.Schema`): the full
  create-event-then-see-activity-then-see-it-in-the-feed flow from 4.2,
  as an automated test rather than manual GraphiQL clicking.
- **Subscription test**: assert that creating an event via the
  `createCalendarEvent` mutation results in a message on a subscribed
  `canvasActivityStreamed` topic — `Absinthe.Phoenix`'s test helpers cover
  this; check its docs for the current test-subscription pattern for your
  version.
- **Federation adapter test**: once a real adapter exists, test that
  `federated: true` circles call `publish_event/1` and `federated: false`
  circles never do.

---

## 5. Extending: adding a new mode (worked example — Vault)

This is the recipe every future mode (Vault, Files, Chat, AI, Studio)
follows, using Vault as the concrete example. Skip straight to whichever
step matches how far along that mode's backend already is.

**If Vault has no backend yet:** point its UI at the generic
`recordActivity` mutation directly (see 4.2's `LogVaultActivity` example,
or `core/hooks/useCanvasActivity.ts`'s `useRecordActivity` hook) and build
`VaultMode.tsx` around that same hook file's `useObjectActivities` /
`useCanvasActivities` for reading. No backend changes needed to get a
working (if minimal) Vault activity trail.

**Once Vault has its own Ash resources** (e.g. `Przma.Vault.Item`):

1. In `Przma.Vault.Item`'s create/update resolver (mirroring
   `PrzmaWeb.Resolvers.Calendar.create_event/3`), call:

   ```elixir
   PrzmaWeb.CanvasActivity.record(%{
     actor_id: user.id,
     mode: :vault,
     verb: "create",
     object_type: "VaultItem",
     object_id: item.id,
     circle_id: item.circle_id,
     summary: "Added a LiGHT Moment: #{item.title}"
   })
   ```

2. Add `object_type: "VaultItem"` to the per-mode conventions table in
   `ARCHITECTURE.md` section 4a if it isn't already covered — keep that
   table as the source of truth so Files/Chat/AI/Studio don't collide on
   verb naming.
3. Switch `VaultMode.tsx` from calling `useRecordActivity` (the generic
   bridge mutation) to calling Vault's own real mutations, which now write
   activity server-side — same pattern as Calendar's transition from "no
   backend" to "has a backend."
4. Nothing about `canvasActivities`, `objectActivities`,
   `canvasActivityStreamed`, or `ActivityFeed.tsx` changes — they already
   work for any `mode`/`object_type` combination.

---

## 5a. Extending: embedding a LiveView-backed mode (worked example — Studio)

This is the recipe for a mode whose backend is an existing Phoenix
LiveView app rather than (or in addition to) a GraphQL resource — see
`ARCHITECTURE.md` section 12 for the full design rationale. Studio is
the worked example here, since it's believed to be built on BeaconCMS
(LiveView-based) — confirm that's still accurate before following this
literally.

1. **Decide if you need path A (UI embedding), path B (data
   integration), or both** — see `ARCHITECTURE.md` section 12 for what
   each gets you. Studio uses both.

2. **Path A — embed the LiveView UI:**
   - Identify (or create) a LiveView route suitable for embedding —
     ideally a focused "embed" view rather than the full app chrome
     (nav bars, etc. that would look wrong inside the canvas's own
     mode surface). The scaffold assumes a placeholder `/studio/embed`
     route in `StudioMode.tsx`'s `STUDIO_LIVEVIEW_URL` — replace it
     with your real route.
   - Confirm that route's plug pipeline allows framing from the
     canvas's origin. If it currently goes through
     `plug :put_secure_browser_headers` (or PRZMA's equivalent) with
     no override, the browser will silently refuse to render the
     iframe — you likely need a dedicated pipeline for
     canvas-embeddable routes that sets `frame-ancestors` explicitly,
     scoped to just those routes.
   - If the LiveView route lives on a different origin than the canvas
     host page, plan for either a reverse proxy (so it's same-origin
     from the browser's perspective) or a signed token the LiveView
     mount validates — plain cookie auth will not reliably survive a
     cross-origin iframe.
   - Point `LiveViewEmbed`'s `src` at the confirmed route:
     ```tsx
     <LiveViewEmbed src="/studio/embed" title="PRZMA Studio" />
     ```

3. **Path B — data integration:** in the LiveView's own
   `handle_event`/`handle_info` callbacks, call
   `PrzmaWeb.CanvasActivity.record/1` the same way any GraphQL resolver
   would — see the `PrzmaWeb.StudioLive` example in `ARCHITECTURE.md`
   section 12. This is what makes Studio's actions show up in
   `ActivityFeed` and in `useObjectActivities` lookups for the entity
   Studio just touched, without the React app needing to reach inside
   the iframe (it can't — iframes are isolated by design).

4. **Wire it into the canvas:** `CanvasShell.tsx`'s `MODE_COMPONENTS`
   already maps `studio` to `StudioMode` — no changes needed there
   unless you're adding a different LiveView-backed mode, in which case
   copy the same `studio: StudioMode` pattern.

5. **Test independently before combining:** load the embed route
   directly in a browser tab first to confirm it renders and that
   auth works outside an iframe context, then confirm the iframe embed
   separately from confirming that `handle_event` calls are actually
   reaching `PrzmaWeb.CanvasActivity.record/1` (e.g. via logs or by
   watching `ActivityFeed` update) — debugging both at once makes it
   hard to tell which layer failed.

---

## 6. Operational notes

- **PubSub scaling**: start on whatever local adapter Phoenix.PubSub
  defaults to (section 6 of `ARCHITECTURE.md`); move to
  `phoenix_pubsub_redis` (verify current status) when you need multi-node
  fan-out; NATS needs its own adapter you'd have to write or find (see the
  same section — I could not verify a maintained one exists).
- **LanceDB vs. PostgreSQL**: this scaffold puts everything in PostgreSQL
  for simplicity. Per ADR-001, move large payloads — `AgentJob.input`/
  `output`, `CanvasActivity.payload` if it grows to hold full object
  snapshots — into LanceDB, content-addressed, with only a
  reference/hash left in the Postgres column, once payload sizes justify
  it.
- **Federation rollout**: keep `federated: false` as the default for every
  circle until the real adapter (2.7) is written, tested, and you've
  decided the answers to the open questions in `ARCHITECTURE.md` section
  10 (auto-default federated for public circles? hard-block it for
  private ones?).

---

## 7. Troubleshooting

| Symptom | Likely cause |
|---|---|
| Migrations don't generate / fail | Ash/AshPostgres version mismatch with the DSL used in the resource files — see 2.4 and the per-file "verify against your pinned version" comments |
| Subscription never fires | PubSub server name mismatch between `Przma.PubSub` (assumed) and your actual config; or `Absinthe.Phoenix.Socket` not mounted (2.5) |
| `Federation.publish/1` raises | `:calendar_federation_adapter` not configured — see 2.7 |
| GraphQL resolvers crash on `current_user` | Context plug (2.6) not wired, or wired but not populating `current_user` |
| Canvas loads but activity feed is always empty | Circle ID mismatch between what the calendar mode and `ActivityFeed` are passed — both need the *same* `circleId` prop from the parent route |
| `has_many :activities` relationship on `CalendarEvent` won't compile | Use `Przma.Canvas.Activity`'s `for_object` read action directly instead — see the caveat in `calendar_event.ex` and `ARCHITECTURE.md`'s checklist |
| `LiveViewEmbed`'s iframe stays blank / browser console shows a frame-ancestors or X-Frame-Options refusal | The embedded LiveView route's plug pipeline is blocking framing (Phoenix's default secure-headers plug usually does) — give canvas-embeddable routes their own pipeline that allows the canvas's origin, see 5a |
| Embedded LiveView loads but shows a logged-out/unauthenticated state | Cookie-based LiveView session auth doesn't cross origins in an iframe — confirm the embed is actually same-origin, or add a token-based auth path, see 5a |
| Studio actions don't appear in `ActivityFeed` even though the embed renders | Expected unless the LiveView's `handle_event`/`handle_info` calls `PrzmaWeb.CanvasActivity.record/1` itself — the iframe gives the React app no visibility into what happens inside it, see `ARCHITECTURE.md` section 12 |

For anything not on this list, the per-file comments and
`ARCHITECTURE.md`'s verification checklist are the next place to look —
most likely causes are one of the explicitly-flagged "verify against your
pinned version" spots rather than a logic error in the scaffold's design.

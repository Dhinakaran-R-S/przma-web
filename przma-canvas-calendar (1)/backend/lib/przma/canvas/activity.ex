defmodule Przma.Canvas.Activity do
  @moduledoc """
  The activity-stream backbone for the canvas: an actor/verb/object
  record (ActivityStreams 2.0-shaped, matching PRZMA's existing
  activity-stream approach) capturing something that happened on the
  canvas — a calendar event scheduled or updated, a resource shared,
  a task assigned, an agent job triggered, and so on for other modes
  as they're built out.

  This is what makes the canvas addressable "by event id": every
  Activity row's `object_id` points at the concrete entity it's
  about (e.g. a `Przma.Calendar.CalendarEvent.id`), so you can pull
  "the full history of this one event" via `for_object`, or "what's
  happened in this circle recently" via `for_circle_feed` — the
  canvas's live cross-mode feed reads from this table, not by
  polling each mode's own resource separately.

  This resource is deliberately generic (`object_type` is a plain
  string, not an enum) so it isn't calendar-specific — Vault, Files,
  Chat, AI, and Studio modes should write their own Activity rows the
  same way once they're built, rather than each mode inventing its
  own activity/history mechanism. `mode` (a closed enum, unlike
  `object_type`) says which of the six canvas surfaces produced the
  row, so the canvas-wide feed can be filtered by surface
  ("show me only AI activity") without having to know every
  `object_type` string that surface might ever use.

  This is the GraphQL "template" every mode should use: write via the
  generic `recordActivity` mutation (or the shared
  `PrzmaWeb.CanvasActivity.record/1` Elixir function, callable from a
  mode's own resolver, which is what Calendar does, or from a LiveView
  directly — see ARCHITECTURE.md section 12), then read via
  `canvasActivities` / `objectActivities` and subscribe via
  `canvasActivityStreamed` — the same three read operations regardless
  of which mode wrote the row. See ARCHITECTURE.md section 4 for the
  per-mode object_type/verb conventions.

  Note on how rows get created: this scaffold writes Activity rows
  explicitly from the GraphQL resolvers (see
  `PrzmaWeb.Resolvers.Calendar.create_event/3` /
  `update_event/3`) rather than via an Ash after-action hook or
  Notifier. That's a deliberate choice for this draft — an
  explicit, inspectable call is easier to verify than an Ash
  lifecycle hook whose exact DSL I can't confirm against your
  pinned version — but a `Notifier`
  (https://hexdocs.pm/ash/notifiers.html) is the more idiomatic
  place for this once you've confirmed that API, so every mode gets
  activity logging "for free" instead of resolvers needing to
  remember to call it.

  Because this row is already shaped like actor/verb/object, it's
  also a natural fit to hand to `Przma.Calendar.Federation.publish/1`
  for the ActivityPub path later, instead of (or alongside) the raw
  CalendarEvent — worth revisiting once the federation adapter is
  real; not changed here to avoid coupling two unverified pieces
  together.

  Verify Ash DSL details against your pinned Ash version before use.
  """
  use Ash.Resource,
    domain: Przma.Canvas,
    data_layer: AshPostgres.DataLayer

  postgres do
    table "canvas_activities"
    repo Przma.Repo
  end

  attributes do
    uuid_primary_key :id

    attribute :actor_id, :uuid, allow_nil?: false

    # Which of the six canvas surfaces produced this activity. Closed
    # enum (unlike object_type below) because the set of modes is
    # small and stable, and filtering the canvas-wide feed by mode
    # ("just AI activity", "just calendar activity") is a first-class
    # use case.
    attribute :mode, :atom,
      constraints: [one_of: [:vault, :files, :chat, :calendar, :ai, :studio]],
      allow_nil?: false

    # ActivityStreams-style verb, kept as an open string ("create",
    # "update", "schedule", "share", "assign", "complete", "cancel",
    # "join", "broadcast", ...) rather than a closed enum, so new
    # modes/verbs don't require a migration.
    attribute :verb, :string, allow_nil?: false

    # What kind of thing this activity is about, e.g. "CalendarEvent",
    # "ResourceShare", "TaskAssignment", "VaultItem" (once that mode
    # exists). Paired with object_id below for a polymorphic reference
    # without a hard foreign key to any one resource.
    attribute :object_type, :string, allow_nil?: false

    # The concrete entity's own id — this is the "tied to an event
    # id" part. For a calendar event activity, this is the
    # CalendarEvent's id.
    attribute :object_id, :uuid, allow_nil?: false

    # Short human-readable line for feed rendering without a join,
    # e.g. "Olimyam scheduled a Meeting: Q3 Planning".
    attribute :summary, :string

    # Optional AS2-shaped snapshot of the object at the time of the
    # activity (JSON-encoded), for feed rendering without re-fetching
    # the live object. Kept as a plain string/JSON column here;
    # consider whether this belongs in LanceDB instead if payloads
    # grow large, per ADR-001.
    attribute :payload, :string

    attribute :occurred_at, :utc_datetime_usec, allow_nil?: false
    timestamps()
  end

  relationships do
    belongs_to :circle, Przma.Calendar.Circle, allow_nil?: false
    belongs_to :canvas_session, Przma.Canvas.Session
  end

  actions do
    defaults [:read, :destroy]

    create :create do
      accept [
        :actor_id,
        :mode,
        :verb,
        :object_type,
        :object_id,
        :summary,
        :payload,
        :occurred_at,
        :circle_id,
        :canvas_session_id
      ]
    end

    read :for_circle_feed do
      argument :circle_id, :uuid, allow_nil?: false
      # Optional mode filter for the canvas-wide feed, e.g. only :ai
      # or only :calendar activity. Empty/omitted means all modes.
      argument :modes, {:array, :atom}, constraints: [items: [one_of: [:vault, :files, :chat, :calendar, :ai, :studio]]]

      filter expr(
               circle_id == ^arg(:circle_id) and
                 (is_nil(^arg(:modes)) or mode in ^arg(:modes))
             )

      # TODO: order by occurred_at desc and support a `limit`/`before`
      # cursor arg for pagination — verify Ash.Query.sort/2 and
      # pagination options, and the `is_nil(^arg(...)) or ... in
      # ^arg(...)` optional-filter pattern above, against your pinned
      # Ash version — the "optional argument" idiom in particular
      # varies between Ash releases.
    end

    read :for_object do
      argument :object_type, :string, allow_nil?: false
      argument :object_id, :uuid, allow_nil?: false
      filter expr(object_type == ^arg(:object_type) and object_id == ^arg(:object_id))
    end
  end
end

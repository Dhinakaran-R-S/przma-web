defmodule Przma.Calendar.CalendarEvent do
  @moduledoc """
  A scheduled event/activity-stream item. `kind` covers every
  category named in the request: broadcasting, meetings,
  conferencing, task management, data sharing, agentic AI
  processing, and resource sharing. Relational/shared metadata is
  stored in PostgreSQL per PRZMA's locked ADR-001; large payloads
  (agent job input/output, attachments) should be content-addressed
  into LanceDB/S3-compatible storage and referenced here by
  ref/hash, not stored inline.

  Verify Ash DSL details (especially the `read :for_circle_in_range`
  filter/expr syntax below) against your pinned Ash version — range
  filtering syntax is one of the areas most likely to have changed
  between Ash releases. The `activities` relationship below
  (`has_many ... no_attributes?: true, filter: expr(...)`) is an
  Ash "manual"-style relationship pattern I'm less certain of than
  the rest of this file — confirm that exact option combination
  against `Ash.Resource.Dsl` for your version; a plain query against
  `Przma.Canvas.Activity` using the `for_object` read action (passing
  `object_type: "CalendarEvent", object_id: event.id`) is the
  fallback if this relationship shape doesn't compile as written.
  """
  use Ash.Resource,
    domain: Przma.Calendar,
    data_layer: AshPostgres.DataLayer

  postgres do
    table "calendar_events"
    repo Przma.Repo
  end

  attributes do
    uuid_primary_key :id

    attribute :kind, :atom,
      constraints: [
        one_of: [:broadcast, :meeting, :conference, :task, :data_share, :agent_job, :resource_share]
      ],
      allow_nil?: false

    attribute :status, :atom,
      constraints: [one_of: [:draft, :scheduled, :in_progress, :completed, :cancelled]],
      default: :draft

    attribute :title, :string, allow_nil?: false
    attribute :description, :string
    attribute :starts_at, :utc_datetime_usec, allow_nil?: false
    attribute :ends_at, :utc_datetime_usec
    attribute :created_by, :uuid, allow_nil?: false
    attribute :attendee_ids, {:array, :uuid}, default: []

    # 7P practice taxonomy (Cherish LiGHT Moments, Healing Habits, etc.)
    # and any other free-form labels, layered on top of `kind` rather
    # than replacing it — per your decision to keep EventKind a
    # separate, broader classification.
    attribute :tags, {:array, :string}, default: []

    timestamps()
  end

  relationships do
    belongs_to :circle, Przma.Calendar.Circle, allow_nil?: false
    belongs_to :canvas_session, Przma.Canvas.Session
    has_many :resource_shares, Przma.Calendar.ResourceShare
    has_one :agent_job, Przma.Calendar.AgentJob
    has_many :task_assignments, Przma.Calendar.TaskAssignment

    # Every create/update on this resource should also produce a
    # Przma.Canvas.Activity row (object_type: "CalendarEvent",
    # object_id: this event's id) — see the resolver-level calls in
    # PrzmaWeb.Resolvers.Calendar. This relationship is read-only
    # convenience for querying an event's own activity trail; it does
    # not create activities itself.
    has_many :activities, Przma.Canvas.Activity,
      no_attributes?: true,
      filter: expr(object_type == "CalendarEvent" and object_id == parent(id))
  end

  actions do
    defaults [:read, :destroy]

    create :create do
      accept [
        :kind,
        :title,
        :description,
        :starts_at,
        :ends_at,
        :created_by,
        :attendee_ids,
        :circle_id,
        :canvas_session_id,
        :tags
      ]
    end

    update :update do
      accept [:title, :description, :starts_at, :ends_at, :status, :attendee_ids, :tags]
    end

    read :for_circle_in_range do
      argument :circle_id, :uuid, allow_nil?: false
      argument :from, :utc_datetime_usec
      argument :to, :utc_datetime_usec

      filter expr(circle_id == ^arg(:circle_id))

      # TODO: add starts_at >= from / ends_at <= to filtering once
      # verified — e.g. something like:
      #   filter expr(circle_id == ^arg(:circle_id) and starts_at >= ^arg(:from))
      # but confirm the exact optional-argument / range-comparison
      # pattern against current Ash.Query docs before shipping this.
    end
  end
end

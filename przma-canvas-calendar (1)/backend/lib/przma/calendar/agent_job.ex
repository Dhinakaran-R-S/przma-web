defmodule Przma.Calendar.AgentJob do
  @moduledoc """
  Tracks an agentic AI processing job scheduled or triggered from a
  calendar event — e.g. Oli (or a domain-Oli variant, per PRZMA's
  existing domain-Oli deployment design) running a task at a
  scheduled time.

  Per your confirmation, this is the FIRST agent job-tracking table
  in PRZMA rather than a wrapper around existing infrastructure — so
  it's shaped to be reusable as the general job-tracking pattern for
  agent work elsewhere in PRZMA too (retry/attempts/priority/error),
  not just calendar-triggered jobs. Actual execution should still be
  handed off to a real job runner (Oban is the common choice in the
  Elixir ecosystem, but verify that's actually what you want to
  standardize on) — this resource only tracks scheduling and status,
  it does not run agent work itself.

  The `mark_started` / `mark_finished` / `mark_failed` update actions
  below use `change set_attribute(...)` with an anonymous function as
  the value, which needs verifying against your Ash version's
  `Ash.Resource.Change.Builtins.set_attribute/2` docs — some Ash
  versions expect a literal, a changeset function, or a dedicated
  Change module instead. Treat this as illustrative, not
  copy-paste-safe.
  """
  use Ash.Resource,
    domain: Przma.Calendar,
    data_layer: AshPostgres.DataLayer

  postgres do
    table "agent_jobs"
    repo Przma.Repo
  end

  attributes do
    uuid_primary_key :id
    attribute :agent_type, :string, allow_nil?: false

    attribute :status, :atom,
      constraints: [one_of: [:queued, :running, :succeeded, :failed]],
      default: :queued

    attribute :input, :string
    attribute :output, :string
    attribute :error, :string

    # General-purpose job-tracking fields, included because this is
    # the first such table in PRZMA and is meant to be a reusable
    # pattern, not because the calendar mode itself needs retries.
    attribute :priority, :integer, default: 0
    attribute :attempts, :integer, default: 0
    attribute :max_attempts, :integer, default: 3

    attribute :queued_at, :utc_datetime_usec
    attribute :started_at, :utc_datetime_usec
    attribute :finished_at, :utc_datetime_usec
    timestamps()
  end

  relationships do
    belongs_to :event, Przma.Calendar.CalendarEvent
  end

  actions do
    defaults [:read, :destroy]

    create :create do
      accept [:agent_type, :input, :status, :priority, :max_attempts, :event_id]
      change set_attribute(:queued_at, &DateTime.utc_now/0)
    end

    update :mark_started do
      accept []
      change set_attribute(:status, :running)
      change set_attribute(:started_at, &DateTime.utc_now/0)
      change atomic_update(:attempts, expr(attempts + 1))
    end

    update :mark_finished do
      accept [:output]
      change set_attribute(:status, :succeeded)
      change set_attribute(:finished_at, &DateTime.utc_now/0)
    end

    update :mark_failed do
      accept [:error]
      change set_attribute(:status, :failed)
      change set_attribute(:finished_at, &DateTime.utc_now/0)
    end
  end
end

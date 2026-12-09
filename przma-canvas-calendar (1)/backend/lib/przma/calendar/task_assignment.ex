defmodule Przma.Calendar.TaskAssignment do
  @moduledoc """
  Assigns a calendar event of kind :task to a specific member, with
  its own status independent of the parent event's status — so a
  task shared with a whole circle can track each person's individual
  completion rather than one shared status.

  Verify DSL details against your pinned Ash version before use.
  """
  use Ash.Resource,
    domain: Przma.Calendar,
    data_layer: AshPostgres.DataLayer

  postgres do
    table "task_assignments"
    repo Przma.Repo
  end

  attributes do
    uuid_primary_key :id
    attribute :assignee_id, :uuid, allow_nil?: false

    attribute :status, :atom,
      constraints: [one_of: [:draft, :scheduled, :in_progress, :completed, :cancelled]],
      default: :scheduled

    attribute :due_at, :utc_datetime_usec
    timestamps()
  end

  relationships do
    belongs_to :event, Przma.Calendar.CalendarEvent, allow_nil?: false
  end

  actions do
    defaults [:read, :destroy]

    create :create do
      accept [:assignee_id, :due_at, :event_id]
    end

    update :update_status do
      accept [:status]
    end
  end
end

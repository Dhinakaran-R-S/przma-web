defmodule PrzmaWeb.Schema.CalendarTypes do
  @moduledoc """
  Absinthe object/enum/input types for the Calendar mode. Mirrors
  schema.graphql at the repo root.

  Verify `object`, `enum`, `field`, `input_object`, and `resolve`
  macro usage against the Absinthe version pinned in your mix.lock —
  this is a design scaffold, not compiled against a live project.
  """
  use Absinthe.Schema.Notation

  enum :circle_visibility do
    value :private
    value :team
    value :public
  end

  enum :event_kind do
    value :broadcast
    value :meeting
    value :conference
    value :task
    value :data_share
    value :agent_job
    value :resource_share
  end

  enum :event_status do
    value :draft
    value :scheduled
    value :in_progress
    value :completed
    value :cancelled
  end

  enum :agent_job_status do
    value :queued
    value :running
    value :succeeded
    value :failed
  end

  object :circle do
    field :id, non_null(:id)
    field :name, non_null(:string)
    field :visibility, non_null(:circle_visibility)
    field :owner_id, non_null(:id)
    field :created_at, non_null(:datetime)

    # Whether this circle also federates through PRZMA's existing
    # ActivityPub-style outbox/inbox/DID sharing (see
    # Przma.Calendar.Federation). In-platform real-time sync applies
    # to every circle regardless of this flag.
    field :federated, non_null(:boolean)

    field :members, non_null(list_of(non_null(:circle_member))) do
      resolve &PrzmaWeb.Resolvers.Calendar.list_members/3
    end
  end

  object :circle_member do
    field :id, non_null(:id)
    field :user_id, non_null(:id)
    field :role, non_null(:string)
    field :joined_at, non_null(:datetime)
  end

  object :calendar_event do
    field :id, non_null(:id)
    field :kind, non_null(:event_kind)
    field :status, non_null(:event_status)
    field :title, non_null(:string)
    field :description, :string
    field :starts_at, non_null(:datetime)
    field :ends_at, :datetime
    field :created_by, non_null(:id)
    field :attendee_ids, non_null(list_of(non_null(:id)))
    field :canvas_session_id, :id

    # 7P practice taxonomy labels (or any other free-form tags),
    # layered on top of `kind` rather than replacing it.
    field :tags, non_null(list_of(non_null(:string)))

    field :created_at, non_null(:datetime)
    field :updated_at, non_null(:datetime)

    field :circle, non_null(:circle) do
      resolve &PrzmaWeb.Resolvers.Calendar.circle_for_event/3
    end

    field :resource_refs, non_null(list_of(non_null(:resource_share))) do
      resolve &PrzmaWeb.Resolvers.Calendar.resource_shares_for_event/3
    end

    field :agent_job, :agent_job do
      resolve &PrzmaWeb.Resolvers.Calendar.agent_job_for_event/3
    end
  end

  object :resource_share do
    field :id, non_null(:id)
    field :resource_type, non_null(:string)
    field :resource_ref, non_null(:string)
    field :permissions, non_null(list_of(non_null(:string)))
    field :expires_at, :datetime

    field :shared_with_circle, non_null(:circle) do
      resolve &PrzmaWeb.Resolvers.Calendar.circle_for_resource_share/3
    end
  end

  object :task_assignment do
    field :id, non_null(:id)
    field :assignee_id, non_null(:id)
    field :status, non_null(:event_status)
    field :due_at, :datetime

    field :event, non_null(:calendar_event) do
      resolve &PrzmaWeb.Resolvers.Calendar.event_for_task/3
    end
  end

  object :agent_job do
    field :id, non_null(:id)
    field :agent_type, non_null(:string)
    field :status, non_null(:agent_job_status)
    field :input, :string
    field :output, :string
    field :error, :string
    field :priority, non_null(:integer)
    field :attempts, non_null(:integer)
    field :max_attempts, non_null(:integer)
    field :queued_at, :datetime
    field :started_at, :datetime
    field :finished_at, :datetime

    field :event, :calendar_event do
      resolve &PrzmaWeb.Resolvers.Calendar.event_for_agent_job/3
    end
  end

  input_object :create_calendar_event_input do
    field :kind, non_null(:event_kind)
    field :title, non_null(:string)
    field :description, :string
    field :starts_at, non_null(:datetime)
    field :ends_at, :datetime
    field :circle_id, non_null(:id)
    field :attendee_ids, list_of(non_null(:id))
    field :canvas_session_id, :id
    field :tags, list_of(non_null(:string))
  end

  input_object :update_calendar_event_input do
    field :title, :string
    field :description, :string
    field :starts_at, :datetime
    field :ends_at, :datetime
    field :status, :event_status
    field :attendee_ids, list_of(non_null(:id))
    field :tags, list_of(non_null(:string))
  end

  input_object :share_resource_input do
    field :resource_type, non_null(:string)
    field :resource_ref, non_null(:string)
    field :circle_id, non_null(:id)
    field :permissions, non_null(list_of(non_null(:string)))
    field :expires_at, :datetime
  end
end

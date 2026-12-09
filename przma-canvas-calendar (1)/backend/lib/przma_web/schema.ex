defmodule PrzmaWeb.Schema do
  @moduledoc """
  Root Absinthe schema wiring together the Calendar and Canvas
  types into Query / Mutation / Subscription. Mirrors
  schema.graphql at the repo root.

  Verify against your pinned Absinthe version before use — in
  particular the `subscription do ... trigger [...] end` config
  block is one of the more version-sensitive parts of Absinthe's
  API and should be checked against
  https://hexdocs.pm/absinthe/subscriptions.html for your version.

  You will also need a scalar for :datetime (e.g. via the
  `absinthe_scalars` or `absinthe_plug` DateTime scalar helpers, or
  a custom `scalar :datetime do ... end` definition) — this schema
  assumes one is imported but does not define it here.
  """
  use Absinthe.Schema

  import_types PrzmaWeb.Schema.CalendarTypes
  import_types PrzmaWeb.Schema.CanvasTypes

  query do
    field :calendar_events, non_null(list_of(non_null(:calendar_event))) do
      arg :circle_id, non_null(:id)
      arg :from, :datetime
      arg :to, :datetime
      arg :kind, :event_kind
      resolve &PrzmaWeb.Resolvers.Calendar.list_events/3
    end

    field :calendar_event, :calendar_event do
      arg :id, non_null(:id)
      resolve &PrzmaWeb.Resolvers.Calendar.get_event/3
    end

    field :my_circles, non_null(list_of(non_null(:circle))) do
      resolve &PrzmaWeb.Resolvers.Calendar.list_my_circles/3
    end

    field :circle, :circle do
      arg :id, non_null(:id)
      resolve &PrzmaWeb.Resolvers.Calendar.get_circle/3
    end

    field :canvas_session, :canvas_session do
      arg :id, non_null(:id)
      resolve &PrzmaWeb.Resolvers.Canvas.get_session/3
    end

    field :agent_job, :agent_job do
      arg :id, non_null(:id)
      resolve &PrzmaWeb.Resolvers.Calendar.get_agent_job/3
    end

    field :canvas_activities, non_null(list_of(non_null(:canvas_activity))) do
      arg :circle_id, non_null(:id)
      arg :modes, list_of(non_null(:canvas_mode))
      resolve &PrzmaWeb.Resolvers.Canvas.list_activities/3
    end

    field :object_activities, non_null(list_of(non_null(:canvas_activity))) do
      arg :object_type, non_null(:string)
      arg :object_id, non_null(:id)
      resolve &PrzmaWeb.Resolvers.Canvas.object_activities/3
    end
  end

  mutation do
    field :create_calendar_event, non_null(:calendar_event) do
      arg :input, non_null(:create_calendar_event_input)
      resolve &PrzmaWeb.Resolvers.Calendar.create_event/3
    end

    field :update_calendar_event, non_null(:calendar_event) do
      arg :id, non_null(:id)
      arg :input, non_null(:update_calendar_event_input)
      resolve &PrzmaWeb.Resolvers.Calendar.update_event/3
    end

    field :delete_calendar_event, non_null(:boolean) do
      arg :id, non_null(:id)
      resolve &PrzmaWeb.Resolvers.Calendar.delete_event/3
    end

    field :create_circle, non_null(:circle) do
      arg :name, non_null(:string)
      arg :visibility, non_null(:circle_visibility)
      arg :federated, :boolean
      resolve &PrzmaWeb.Resolvers.Calendar.create_circle/3
    end

    field :invite_to_circle, non_null(:circle_member) do
      arg :circle_id, non_null(:id)
      arg :user_id, non_null(:id)
      arg :role, non_null(:string)
      resolve &PrzmaWeb.Resolvers.Calendar.invite_to_circle/3
    end

    field :remove_from_circle, non_null(:boolean) do
      arg :circle_id, non_null(:id)
      arg :user_id, non_null(:id)
      resolve &PrzmaWeb.Resolvers.Calendar.remove_from_circle/3
    end

    field :share_resource, non_null(:resource_share) do
      arg :input, non_null(:share_resource_input)
      resolve &PrzmaWeb.Resolvers.Calendar.share_resource/3
    end

    field :revoke_resource_share, non_null(:boolean) do
      arg :id, non_null(:id)
      resolve &PrzmaWeb.Resolvers.Calendar.revoke_resource_share/3
    end

    field :assign_task, non_null(:task_assignment) do
      arg :event_id, non_null(:id)
      arg :assignee_id, non_null(:id)
      arg :due_at, :datetime
      resolve &PrzmaWeb.Resolvers.Calendar.assign_task/3
    end

    field :update_task_status, non_null(:task_assignment) do
      arg :id, non_null(:id)
      arg :status, non_null(:event_status)
      resolve &PrzmaWeb.Resolvers.Calendar.update_task_status/3
    end

    field :trigger_agent_job, non_null(:agent_job) do
      arg :event_id, non_null(:id)
      arg :agent_type, non_null(:string)
      arg :input, :string
      resolve &PrzmaWeb.Resolvers.Calendar.trigger_agent_job/3
    end

    # The generic activity-template mutation: any mode/client can log
    # an activity through here (see PrzmaWeb.Resolvers.Canvas
    # moduledoc). Calendar doesn't use this directly — its own
    # mutations call the shared record_activity/1 function
    # server-side — but Vault/Files/Chat/AI/Studio can point straight
    # at this mutation before they have resource+resolver layers of
    # their own.
    field :record_activity, non_null(:canvas_activity) do
      arg :input, non_null(:record_activity_input)
      resolve &PrzmaWeb.Resolvers.Canvas.create_activity/3
    end
  end

  subscription do
    field :calendar_updated, non_null(:calendar_event) do
      arg :circle_id, non_null(:id)

      config fn args, _resolution ->
        {:ok, topic: args.circle_id}
      end

      trigger [:create_calendar_event, :update_calendar_event],
        topic: fn event -> event.circle_id end
    end

    field :agent_job_status_changed, non_null(:agent_job) do
      arg :job_id, non_null(:id)

      config fn args, _resolution ->
        {:ok, topic: args.job_id}
      end
    end

    field :canvas_session_updated, non_null(:canvas_session) do
      arg :session_id, non_null(:id)

      config fn args, _resolution ->
        {:ok, topic: args.session_id}
      end
    end

    # This is the canvas's unified, cross-mode live feed: whatever
    # mode produced the activity (calendar today, vault/files/chat
    # later), one subscription per circle is enough for the canvas to
    # render a single timeline rather than one subscription per mode.
    #
    # No `trigger [...]` here on purpose: `trigger` assumes the
    # triggering mutation's own return value already matches this
    # field's type, but our mutations return CalendarEvent, not
    # CanvasActivity — Activity rows are written separately (see
    # PrzmaWeb.Resolvers.Calendar.record_activity/3). That helper
    # calls Absinthe.Subscription.publish/3 directly against this
    # topic once the Activity row exists, instead. Verify
    # Absinthe.Subscription.publish/3's exact signature against your
    # pinned version.
    field :canvas_activity_streamed, non_null(:canvas_activity) do
      arg :circle_id, non_null(:id)

      config fn args, _resolution ->
        {:ok, topic: args.circle_id}
      end

      # Mode filtering happens client-side for this subscription (the
      # topic is per-circle, not per-circle-per-mode) — filter the
      # incoming stream in your client if you only want e.g. :ai
      # activity live. `canvasActivities` (the query) supports
      # server-side mode filtering for the initial feed load instead.
    end
  end
end

defmodule PrzmaWeb.Schema.CanvasTypes do
  @moduledoc """
  Absinthe types for the canvas-wide layer: the session (which modes
  are active) and the Activity stream that ties each mode's data
  entries back to a concrete entity id.

  Verify against your pinned Absinthe version before use.
  """
  use Absinthe.Schema.Notation

  # The six canvas surfaces. Closed enum on purpose (see
  # Przma.Canvas.Activity's moduledoc) — this is the one list every
  # mode's activity rows get classified under, independent of
  # whatever object_type strings that mode uses.
  enum :canvas_mode do
    value :vault
    value :files
    value :chat
    value :calendar
    value :ai
    value :studio
  end

  object :canvas_session do
    field :id, non_null(:id)
    field :owner_id, non_null(:id)
    field :active_modes, non_null(list_of(non_null(:string)))
    field :updated_at, non_null(:datetime)

    field :circle, :circle do
      resolve &PrzmaWeb.Resolvers.Canvas.circle_for_session/3
    end
  end

  object :canvas_activity do
    field :id, non_null(:id)
    field :actor_id, non_null(:id)

    # Which of the six canvas surfaces produced this — see :canvas_mode.
    field :mode, non_null(:canvas_mode)

    field :verb, non_null(:string)

    # object_type + object_id together are the polymorphic pointer
    # back to the concrete entity (e.g. object_type: "CalendarEvent",
    # object_id: that CalendarEvent's own id).
    field :object_type, non_null(:string)
    field :object_id, non_null(:id)

    field :summary, :string
    field :payload, :string
    field :occurred_at, non_null(:datetime)

    field :circle, non_null(:circle) do
      resolve &PrzmaWeb.Resolvers.Canvas.circle_for_activity/3
    end
  end

  input_object :record_activity_input do
    field :mode, non_null(:canvas_mode)
    field :verb, non_null(:string)
    field :object_type, non_null(:string)
    field :object_id, non_null(:id)
    field :circle_id, non_null(:id)
    field :canvas_session_id, :id
    field :summary, :string
    field :payload, :string
  end
end

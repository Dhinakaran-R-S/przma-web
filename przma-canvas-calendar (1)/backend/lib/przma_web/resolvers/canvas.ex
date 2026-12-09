defmodule PrzmaWeb.Resolvers.Canvas do
  @moduledoc """
  Resolvers for CanvasSession and the canvas-wide Activity stream.

  The actual "write an Activity row and publish it" logic used to live
  here as `record_activity/1`, but has moved to `PrzmaWeb.CanvasActivity`
  so that non-GraphQL callers — specifically LiveViews, see
  ARCHITECTURE.md section 12 — can call it without reaching into a
  `Resolvers.*` module. This module now just delegates. If you have
  code elsewhere still calling `PrzmaWeb.Resolvers.Canvas.record_activity/1`
  directly, update it to call `PrzmaWeb.CanvasActivity.record/1` instead;
  this file keeps a deprecated pass-through below so nothing breaks in
  the meantime.

  See the caveats in PrzmaWeb.Resolvers.Calendar about verifying the
  Ash call convention against your pinned version — they apply here
  too.
  """

  alias Przma.Canvas

  def get_session(_parent, %{id: id}, _resolution) do
    Ash.get(Canvas.Session, id)
  end

  def circle_for_session(session, _args, _resolution), do: {:ok, session.circle}

  @doc "The canvas's live cross-mode feed for a circle, optionally filtered by mode."
  def list_activities(_parent, args, _resolution) do
    Canvas.Activity
    |> Ash.Query.for_read(:for_circle_feed, args)
    |> Ash.read()
  end

  @doc """
  The activity trail for one concrete entity, e.g. every activity
  recorded against a single CalendarEvent — this is the "tied to an
  event id" lookup, and it works the same way for any mode's entities.
  """
  def object_activities(_parent, %{object_type: object_type, object_id: object_id}, _resolution) do
    Canvas.Activity
    |> Ash.Query.for_read(:for_object, %{object_type: object_type, object_id: object_id})
    |> Ash.read()
  end

  def circle_for_activity(activity, _args, _resolution), do: {:ok, activity.circle}

  @doc """
  Generic mutation resolver: any mode/client can log an activity
  directly through `Mutation.recordActivity` without that mode
  having its own dedicated mutation yet. Useful for Vault/Files/
  Chat/AI/Studio before they have full resource+resolver layers of
  their own — point their UI at this until each mode's server-side
  code is ready to call `PrzmaWeb.CanvasActivity.record/1` itself
  (which is what `PrzmaWeb.Resolvers.Calendar` does for calendar
  events, and what a LiveView can do too — see ARCHITECTURE.md
  section 12).
  """
  def create_activity(_parent, %{input: input}, %{context: %{current_user: user}}) do
    input
    |> Map.put(:actor_id, user.id)
    |> Map.put_new_lazy(:occurred_at, &DateTime.utc_now/0)
    |> PrzmaWeb.CanvasActivity.record()
  end

  @deprecated "Call PrzmaWeb.CanvasActivity.record/1 instead"
  def record_activity(attrs), do: PrzmaWeb.CanvasActivity.record(attrs)
end

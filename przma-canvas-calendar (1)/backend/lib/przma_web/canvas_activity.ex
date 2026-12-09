defmodule PrzmaWeb.CanvasActivity do
  @moduledoc """
  The ONE shared path for writing a Przma.Canvas.Activity row AND
  publishing it live to `Subscription.canvasActivityStreamed`.

  Pulled out of `PrzmaWeb.Resolvers.Canvas` (where it originally lived)
  specifically so LiveViews can call it directly. `PrzmaWeb.Resolvers.*`
  is a GraphQL-specific namespace — it would be a layering smell for a
  LiveView (a different part of the same web layer) to reach into a
  module named `Resolvers.Canvas`, even though nothing would have
  technically broken. This module has no GraphQL-specific meaning; it's
  just "write an activity and tell anyone listening," callable from a
  GraphQL resolver, a LiveView's `handle_event`/`handle_info`, or
  anywhere else in `PrzmaWeb`. See ARCHITECTURE.md section 12 for the
  LiveView integration this exists for.

  Every mode's own write path (calendar's resolvers today; vault/files/
  chat/ai/studio resolvers, or a LiveView, later) should call `record/1`
  here instead of calling `Ash.create/2` on `Przma.Canvas.Activity`
  directly, so there is exactly one place that knows how activities get
  published.
  """

  require Logger

  alias Przma.Canvas

  @doc """
  Writes the Activity row and publishes it. Best-effort on the publish
  step: if the Activity row itself fails to write, that's returned as
  an error to the caller (a mode's write probably shouldn't silently
  lose its activity record); if the row writes but the subscription
  publish raises, that's caught and logged rather than failing the
  whole operation — replace `Logger.warning` with PRZMA's actual
  logging convention if different.

  `attrs` must include :actor_id, :mode, :verb, :object_type,
  :object_id, :circle_id, and may include :canvas_session_id, :summary,
  :payload, :occurred_at (defaults to now if omitted).
  """
  def record(attrs) do
    attrs = Map.put_new_lazy(attrs, :occurred_at, &DateTime.utc_now/0)

    with {:ok, activity} <- Ash.create(Canvas.Activity, attrs) do
      publish(activity)
      {:ok, activity}
    end
  end

  defp publish(activity) do
    # Verify Absinthe.Subscription.publish/3's exact signature
    # (endpoint module, data, [field: topic]) against your pinned
    # Absinthe version — see the comment on `canvas_activity_streamed`
    # in PrzmaWeb.Schema.
    Absinthe.Subscription.publish(PrzmaWeb.Endpoint, activity,
      canvas_activity_streamed: activity.circle_id
    )
  rescue
    error -> Logger.warning("canvas activity publish failed: #{inspect(error)}")
  end
end

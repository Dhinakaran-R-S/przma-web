defmodule PrzmaWeb.CalendarPresence do
  @moduledoc """
  Tracks which circle members are currently online, for the
  "simpler, in-platform-only" real-time layer you asked for —
  distinct from (and always-on regardless of) the ActivityPub
  federation path in Przma.Calendar.Federation.

  This is what lets the canvas show who's online in a circle right
  now and enables truly live co-editing affordances (e.g. "Priya is
  viewing this event"), on top of the `calendar_updated` GraphQL
  subscription which handles the actual data sync.

  Written against the general `use Phoenix.Presence` shape
  (https://hexdocs.pm/phoenix/Phoenix.Presence.html). Verify the
  exact `track/4`, `list/1`, and required `pubsub_server`/`otp_app`
  config against the Phoenix version pinned in your mix.lock, and
  confirm `Przma.PubSub` is the actual name of your endpoint's
  configured PubSub server (it's a per-app convention, not a fixed
  Phoenix name).

  Typical usage from a channel/socket join on topic
  "circle:<circle_id>":

      def join("circle:" <> circle_id, _params, socket) do
        send(self(), :after_join)
        {:ok, assign(socket, :circle_id, circle_id)}
      end

      def handle_info(:after_join, socket) do
        {:ok, _} =
          PrzmaWeb.CalendarPresence.track(socket, socket.assigns.current_user.id, %{
            online_at: System.system_time(:second)
          })

        push(socket, "presence_state", PrzmaWeb.CalendarPresence.list(socket))
        {:noreply, socket}
      end

  Verify this channel-join shape too — it's illustrative of the
  standard Phoenix Presence pattern, not copied from a running
  PRZMA channel module.
  """
  use Phoenix.Presence,
    otp_app: :przma,
    pubsub_server: Przma.PubSub
end

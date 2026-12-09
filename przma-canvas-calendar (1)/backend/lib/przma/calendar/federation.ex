defmodule Przma.Calendar.Federation do
  @moduledoc """
  Integration seam between calendar events and PRZMA's EXISTING
  ActivityPub-style inbox/outbox/DID sharing.

  Important honesty note: I do not have visibility into your actual
  outbox/inbox/DID modules (their real module and function names), so
  writing direct calls into them here would mean inventing API syntax
  I cannot verify — which I won't do. Instead this defines the
  CONTRACT your existing federation code should satisfy, as a
  behaviour, plus the two call sites where the calendar hooks in. You
  (or whoever owns that code) implement `Przma.Calendar.Federation`
  in a module that delegates to your real outbox/inbox/DID logic, and
  configure it as the adapter.

  Only circles with `federated: true` go through this path — every
  circle, federated or not, still gets the simpler in-platform
  real-time sync (see PrzmaWeb.Calendar.Presence and the
  `calendar_updated` GraphQL subscription), which is unaffected by
  any of this.

      # config/config.exs (or runtime.exs)
      config :przma, :calendar_federation_adapter, MyApp.ActivityPub.CalendarAdapter

      # your existing code, wired to your real outbox/inbox
      defmodule MyApp.ActivityPub.CalendarAdapter do
        @behaviour Przma.Calendar.Federation

        @impl true
        def publish_event(event) do
          # delegate to your existing outbox publish function
        end

        @impl true
        def deliver_incoming(activity) do
          # delegate to your existing inbox handling, then build/
          # update a Przma.Calendar.CalendarEvent from the activity
        end
      end
  """

  alias Przma.Calendar.CalendarEvent

  @callback publish_event(event :: CalendarEvent.t()) :: :ok | {:error, term()}
  @callback deliver_incoming(activity :: map()) :: {:ok, CalendarEvent.t()} | {:error, term()}

  @doc """
  Call after creating/updating a CalendarEvent. Publishes to the
  ActivityPub outbox only if the event's circle is federated;
  otherwise a no-op — the in-platform real-time path already handles
  delivery to online circle members regardless.
  """
  def publish(%CalendarEvent{circle: %{federated: true}} = event) do
    adapter().publish_event(event)
  end

  def publish(_event), do: :skip

  @doc """
  Call from your existing ActivityPub inbox handler when an incoming
  activity is addressed to a federated circle's actor, so it gets
  materialized as a local CalendarEvent (tagged as externally
  sourced — add a `source` attribute if you need to distinguish
  locally-created vs. federated-in events; not included in this
  scaffold since I don't know your inbox activity shape).
  """
  def receive_activity(activity), do: adapter().deliver_incoming(activity)

  defp adapter do
    Application.fetch_env!(:przma, :calendar_federation_adapter)
  end
end

defmodule PrzmaWeb.Resolvers.Calendar do
  @moduledoc """
  Resolver functions bridging Absinthe fields to Ash actions on
  Przma.Calendar resources.

  The `Ash.read/1`, `Ash.get/2`, `Ash.create/2`, `Ash.update/2`,
  `Ash.destroy/1` calls below use the Ash 3.x top-level API style.
  Verify these against the Ash version pinned in your mix.lock —
  earlier Ash versions expose resources' own code-interface
  functions (e.g. `Przma.Calendar.CalendarEvent.create/1`) instead,
  and the calling convention has changed across major versions.
  This file is a design scaffold, not compiled against a live
  project.
  """

  require Logger

  alias Przma.Calendar

  def list_events(_parent, args, _resolution) do
    Calendar.CalendarEvent
    |> Ash.Query.for_read(:for_circle_in_range, args)
    |> Ash.read()
  end

  def get_event(_parent, %{id: id}, _resolution) do
    Ash.get(Calendar.CalendarEvent, id)
  end

  def list_my_circles(_parent, _args, %{context: %{current_user: user}}) do
    Calendar.Circle
    |> Ash.Query.filter(owner_id == ^user.id)
    |> Ash.read()
  end

  def get_circle(_parent, %{id: id}, _resolution) do
    Ash.get(Calendar.Circle, id)
  end

  def get_agent_job(_parent, %{id: id}, _resolution) do
    Ash.get(Calendar.AgentJob, id)
  end

  def create_event(_parent, %{input: input}, %{context: %{current_user: user}}) do
    with {:ok, event} <-
           input
           |> Map.put(:created_by, user.id)
           |> then(&Ash.create(Calendar.CalendarEvent, &1)) do
      record_activity(event, "create", user.id)

      # Federation.publish/1 is a no-op unless the event's circle has
      # federated: true — every event still gets in-platform real-time
      # sync via the calendar_updated subscription regardless. Load
      # the :circle relationship first if your create action doesn't
      # already return it loaded — verify with Ash.load/2.
      Przma.Calendar.Federation.publish(event)
      {:ok, event}
    end
  end

  def update_event(_parent, %{id: id, input: input}, %{context: %{current_user: user}}) do
    with {:ok, event} <- Ash.get(Calendar.CalendarEvent, id),
         {:ok, updated} <- Ash.update(event, input) do
      record_activity(updated, "update", user.id)
      Przma.Calendar.Federation.publish(updated)
      {:ok, updated}
    end
  end

  # Delegates to the ONE shared activity-writing path
  # (PrzmaWeb.CanvasActivity.record/1) that every mode — and, per
  # ARCHITECTURE.md section 12, every LiveView — should use. This
  # keeps Calendar as a worked example other modes' resolvers (or
  # LiveViews) can copy: build your attrs map with :mode set to your
  # mode, :object_type/:object_id pointing at your own entity, and
  # call the same shared function.
  #
  # Best-effort: a failure here is logged, not raised, so activity
  # logging can never take down a calendar write.
  defp record_activity(event, verb, actor_id) do
    case PrzmaWeb.CanvasActivity.record(%{
           actor_id: actor_id,
           mode: :calendar,
           verb: verb,
           object_type: "CalendarEvent",
           object_id: event.id,
           circle_id: event.circle_id,
           canvas_session_id: event.canvas_session_id,
           summary: "#{verb}d a #{event.kind}: #{event.title}"
         }) do
      {:ok, _activity} -> :ok
      {:error, error} -> Logger.warning("canvas activity write failed: #{inspect(error)}")
    end
  end

  def delete_event(_parent, %{id: id}, _resolution) do
    with {:ok, event} <- Ash.get(Calendar.CalendarEvent, id),
         :ok <- Ash.destroy(event) do
      {:ok, true}
    end
  end

  def create_circle(_parent, args, %{context: %{current_user: user}}) do
    # Note: no auto-default of `federated` based on visibility here —
    # per the Circle resource's moduledoc, callers decide explicitly.
    # Add that default in this resolver (or as an Ash change) if you'd
    # rather public circles federate automatically.
    args
    |> Map.put(:owner_id, user.id)
    |> then(&Ash.create(Calendar.Circle, &1))
  end

  def invite_to_circle(_parent, args, _resolution) do
    Ash.create(Calendar.CircleMembership, args)
  end

  def remove_from_circle(_parent, %{circle_id: circle_id, user_id: user_id}, _resolution) do
    with {:ok, [membership]} <-
           Calendar.CircleMembership
           |> Ash.Query.filter(circle_id == ^circle_id and user_id == ^user_id)
           |> Ash.read(),
         :ok <- Ash.destroy(membership) do
      {:ok, true}
    end
  end

  def share_resource(_parent, %{input: input}, _resolution) do
    Ash.create(Calendar.ResourceShare, input)
  end

  def revoke_resource_share(_parent, %{id: id}, _resolution) do
    with {:ok, share} <- Ash.get(Calendar.ResourceShare, id),
         :ok <- Ash.destroy(share) do
      {:ok, true}
    end
  end

  def assign_task(_parent, args, _resolution) do
    Ash.create(Calendar.TaskAssignment, args)
  end

  def update_task_status(_parent, %{id: id, status: status}, _resolution) do
    with {:ok, task} <- Ash.get(Calendar.TaskAssignment, id) do
      Ash.update(task, %{status: status}, action: :update_status)
    end
  end

  def trigger_agent_job(_parent, args, _resolution) do
    with {:ok, job} <- Ash.create(Calendar.AgentJob, Map.put(args, :status, :queued)) do
      # Enqueue actual agent work here — wire this to PRZMA's existing
      # Oli / domain-Oli job runner (Oban, GenServer, or whatever
      # agentic pipeline PRZMA already uses) rather than doing agent
      # work synchronously inside a GraphQL resolver.
      {:ok, job}
    end
  end

  def list_members(circle, _args, _resolution), do: {:ok, circle.members}
  def circle_for_event(event, _args, _resolution), do: {:ok, event.circle}
  def resource_shares_for_event(event, _args, _resolution), do: {:ok, event.resource_shares}
  def agent_job_for_event(event, _args, _resolution), do: {:ok, event.agent_job}
  def circle_for_resource_share(rs, _args, _resolution), do: {:ok, rs.shared_with_circle}
  def event_for_task(task, _args, _resolution), do: {:ok, task.event}
  def event_for_agent_job(job, _args, _resolution), do: {:ok, job.event}
end

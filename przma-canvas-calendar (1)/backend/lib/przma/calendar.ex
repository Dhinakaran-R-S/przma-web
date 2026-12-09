defmodule Przma.Calendar do
  @moduledoc """
  Ash domain grouping the scheduling/calendar resources that back the
  Calendar mode of the PRZMA multi-mode data canvas. Canvas-wide
  concerns (the canvas session itself, and the activity-stream
  backbone) live in the separate `Przma.Canvas` domain instead, since
  they aren't calendar-specific — see that module's moduledoc.

  Written against the general Ash 3.x `use Ash.Domain` / `resources do`
  shape. Verify this against the Ash version pinned in your mix.lock —
  the domain-declaration API has changed across Ash 2.x -> 3.x.
  """
  use Ash.Domain

  resources do
    resource Przma.Calendar.Circle
    resource Przma.Calendar.CircleMembership
    resource Przma.Calendar.CalendarEvent
    resource Przma.Calendar.ResourceShare
    resource Przma.Calendar.TaskAssignment
    resource Przma.Calendar.AgentJob
  end
end

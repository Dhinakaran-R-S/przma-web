defmodule Przma.Canvas do
  @moduledoc """
  Ash domain for canvas-wide concerns shared by every mode (vault,
  files, chat, calendar) — as distinct from `Przma.Calendar`, which
  owns calendar-specific scheduling resources.

  `Przma.Canvas.Activity` is the activity-stream backbone: every
  mode's data entries (a calendar event scheduled, a vault item
  added, a file shared, a chat message sent) get captured here as a
  timestamped actor/verb/object record, tied to the concrete
  entity's own id via `object_id` — matching the activity-stream
  approach already used elsewhere in PRZMA (ActivityStreams 2.0,
  timestamped events) rather than inventing a separate pattern just
  for the canvas.

  Verify `use Ash.Domain` / `resources do` against your pinned Ash
  version, as with the other domain module.
  """
  use Ash.Domain

  resources do
    resource Przma.Canvas.Session
    resource Przma.Canvas.Activity
  end
end

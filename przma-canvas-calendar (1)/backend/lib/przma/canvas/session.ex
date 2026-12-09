defmodule Przma.Canvas.Session do
  @moduledoc """
  Tracks which canvas modes (vault / files / chat / calendar) are
  active for a user's data-canvas session, and which Circle it's
  scoped to for real-time sync.

  Moved here from `Przma.Calendar.CanvasSession` — a canvas session
  is a canvas-wide concern (every mode attaches to it), not a
  calendar-specific one, so it belongs in the `Przma.Canvas` domain
  alongside `Przma.Canvas.Activity`, which is what actually captures
  what happens in a session across modes.

  Verify DSL details against your pinned Ash version before use.
  """
  use Ash.Resource,
    domain: Przma.Canvas,
    data_layer: AshPostgres.DataLayer

  postgres do
    table "canvas_sessions"
    repo Przma.Repo
  end

  attributes do
    uuid_primary_key :id
    attribute :owner_id, :uuid, allow_nil?: false
    attribute :active_modes, {:array, :string}, default: ["calendar"]
    timestamps()
  end

  relationships do
    belongs_to :circle, Przma.Calendar.Circle
    has_many :activities, Przma.Canvas.Activity
  end

  actions do
    defaults [:read, :destroy]

    create :create do
      accept [:owner_id, :active_modes, :circle_id]
    end

    update :update do
      accept [:active_modes, :circle_id]
    end
  end
end

defmodule Przma.Calendar.Circle do
  @moduledoc """
  A sharing circle (private / team / public) that calendar events,
  resource shares, and canvas sessions attach to. This is the
  visibility/audience concept the user's request describes as
  "private, public circle networks" — family and team circles are
  just circles with `visibility: :team` (or `:private`) and specific
  members invited.

  NOTE: written against the general Ash 3.x resource DSL shape as of
  PRZMA's ADR-001 stack (AshPostgres data layer). Verify macro names
  and options (`attribute`, `relationships`, `actions`, `identities`)
  against the Ash version pinned in your mix.lock before compiling —
  this file is a design scaffold, not tested against a live project.
  """
  use Ash.Resource,
    domain: Przma.Calendar,
    data_layer: AshPostgres.DataLayer

  postgres do
    table "circles"
    repo Przma.Repo
  end

  attributes do
    uuid_primary_key :id
    attribute :name, :string, allow_nil?: false
    attribute :visibility, :atom, constraints: [one_of: [:private, :team, :public]], default: :private
    attribute :owner_id, :uuid, allow_nil?: false

    # Whether this circle's events are also mirrored through PRZMA's
    # existing ActivityPub-style outbox/inbox/DID sharing. In-platform
    # real-time sync (Phoenix PubSub + Presence) applies to every
    # circle regardless of this flag — federation is an additional
    # layer on top, not a replacement for it. Intended usage: default
    # true for :public circles, default false for :private/:team, but
    # left as an explicit field rather than derived so an owner can
    # opt a public circle out of federation if they want PRZMA-only
    # public sharing.
    attribute :federated, :boolean, default: false

    timestamps()
  end

  relationships do
    has_many :members, Przma.Calendar.CircleMembership
    has_many :calendar_events, Przma.Calendar.CalendarEvent
  end

  actions do
    defaults [:read, :destroy]

    create :create do
      accept [:name, :visibility, :owner_id, :federated]
    end

    update :update do
      accept [:name, :visibility, :federated]
    end
  end
end

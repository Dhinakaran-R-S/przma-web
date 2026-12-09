defmodule Przma.Calendar.CircleMembership do
  @moduledoc """
  Links a user to a Circle with a role (owner/admin/member/guest).
  Family members, team members, and group members are all
  CircleMembership rows against different Circles — the distinction
  the request draws between "family, team and group members" is a
  matter of which Circle(s) a user belongs to, not a separate schema.

  Verify DSL details against your pinned Ash version before use.
  """
  use Ash.Resource,
    domain: Przma.Calendar,
    data_layer: AshPostgres.DataLayer

  postgres do
    table "circle_memberships"
    repo Przma.Repo
  end

  attributes do
    uuid_primary_key :id
    attribute :user_id, :uuid, allow_nil?: false
    attribute :role, :atom, constraints: [one_of: [:owner, :admin, :member, :guest]], default: :member
    timestamps()
  end

  relationships do
    belongs_to :circle, Przma.Calendar.Circle, allow_nil?: false
  end

  identities do
    identity :unique_membership, [:circle_id, :user_id]
  end

  actions do
    defaults [:read, :destroy]

    create :create do
      accept [:user_id, :role, :circle_id]
    end
  end
end

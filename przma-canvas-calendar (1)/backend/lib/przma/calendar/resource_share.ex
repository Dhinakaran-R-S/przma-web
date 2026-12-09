defmodule Przma.Calendar.ResourceShare do
  @moduledoc """
  Grants a circle access to a resource (file, vault item, dataset,
  link) identified by `resource_type` + `resource_ref`. The
  referenced content itself lives in LanceDB / S3-compatible
  storage per ADR-001 — this resource only tracks the grant
  metadata (who, what permissions, until when) in PostgreSQL.

  Verify DSL details against your pinned Ash version before use.
  """
  use Ash.Resource,
    domain: Przma.Calendar,
    data_layer: AshPostgres.DataLayer

  postgres do
    table "resource_shares"
    repo Przma.Repo
  end

  attributes do
    uuid_primary_key :id
    attribute :resource_type, :string, allow_nil?: false
    attribute :resource_ref, :string, allow_nil?: false
    attribute :permissions, {:array, :string}, default: ["read"]
    attribute :expires_at, :utc_datetime_usec
    timestamps()
  end

  relationships do
    belongs_to :shared_with_circle, Przma.Calendar.Circle, allow_nil?: false
    belongs_to :calendar_event, Przma.Calendar.CalendarEvent
  end

  actions do
    defaults [:read, :destroy]

    create :create do
      accept [
        :resource_type,
        :resource_ref,
        :permissions,
        :expires_at,
        :shared_with_circle_id,
        :calendar_event_id
      ]
    end
  end
end

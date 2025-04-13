defmodule StreamystatServer.Repo.Migrations.AddDeletedToItems do
  use Ecto.Migration

  def change do
    alter table(:jellyfin_items) do
      add :deleted, :boolean, default: false, null: false
    end

    # Add an index to improve query performance when filtering by deleted status
    create index(:jellyfin_items, [:deleted])

    # Add a composite index for common query patterns
    create index(:jellyfin_items, [:library_id, :deleted])
  end
end

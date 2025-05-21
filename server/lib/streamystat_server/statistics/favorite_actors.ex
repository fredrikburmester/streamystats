defmodule StreamystatServer.Statistics.FavoriteActors do
  @moduledoc """
  Functions for analyzing a user's favorite actors based on watch history.
  """

  import Ecto.Query
  alias StreamystatServer.Repo
  alias StreamystatServer.Sessions.Models.PlaybackSession
  alias StreamystatServer.Jellyfin.Models.Item
  require Logger

  @doc """
  Gets the top 5 favorite actors for a user based on watch history.

  This function retrieves all movies watched by a user, extracts the actors
  from each movie, counts the frequency of each actor's appearances,
  and returns the top 5 most frequently watched actors.

  ## Parameters
    * server_id - The ID of the server
    * user_id - The ID of the user to analyze (optional, if nil will not filter by user)
    * limit - The number of actors to return (default: 5)

  ## Returns
    A list of maps containing actor information and watch counts:
    ```
    [
      %{
        name: "Tom Hanks",
        role: "Actor",
        count: 10,
        items: ["Forrest Gump", "Saving Private Ryan", ...],
        jellyfin_id: "actor-id",
        image_tag: "primary-image-tag"
      },
      ...
    ]
    ```
  """
  def get_top_actors(server_id, user_id \\ nil, limit \\ 5) do
    # Query to get all movies watched by the user
    watched_items_query =
      from ps in PlaybackSession,
      where: ps.server_id == ^server_id,
      select: ps.item_jellyfin_id,
      distinct: true

    # Apply user filter if provided
    watched_items_query =
      if is_nil(user_id) do
        watched_items_query
      else
        from ps in watched_items_query, where: ps.user_id == ^user_id
      end

    # Get all watched movie IDs
    watched_item_ids = Repo.all(watched_items_query)

    # Get the actual movie items with their people arrays
    movie_items =
      Repo.all(
        from i in Item,
        where: i.jellyfin_id in ^watched_item_ids and i.type == "Movie" and not is_nil(i.people),
        select: %{
          id: i.id,
          jellyfin_id: i.jellyfin_id,
          name: i.name,
          people: i.people
        }
      )

    # Process the items to count actor appearances
    # Extract actors from movie_items
    actors_with_movies =
      Enum.flat_map(movie_items, fn movie ->
        # Extract actors from people array
        people = movie.people || []

        Enum.filter(people, fn person ->
          # Filter to only include actors
          # Jellyfin typically uses "Actor" as the type for actors
          person["Type"] == "Actor" || person["Role"] == "Actor"
        end)
        |> Enum.map(fn person ->
          # Add movie info to each actor entry
          Map.put(person, "movie", %{
            name: movie.name,
            jellyfin_id: movie.jellyfin_id
          })
        end)
      end)

    # Group by actor and count occurrences
    actors_count =
      Enum.reduce(actors_with_movies, %{}, fn actor, acc ->
        actor_id = actor["Id"]
        actor_name = actor["Name"]

        current = Map.get(acc, actor_id, %{
          "id" => actor_id,
          "name" => actor_name,
          "role" => actor["Type"],
          "count" => 0,
          "items" => [],
          "image_tag" => actor["PrimaryImageTag"]
        })

        updated = %{
          current |
          "count" => current["count"] + 1,
          "items" => [actor["movie"] | current["items"]]
        }

        Map.put(acc, actor_id, updated)
      end)

    # Convert to list and sort by count (descending)
    actors_count
    |> Map.values()
    |> Enum.sort_by(fn actor -> actor["count"] end, :desc)
    |> Enum.take(limit)
    |> Enum.map(fn actor ->
      # Convert to a more user-friendly format
      %{
        name: actor["name"],
        role: actor["role"],
        count: actor["count"],
        items: Enum.map(actor["items"], &(&1.name)),
        jellyfin_id: actor["id"],
        image_tag: actor["image_tag"]
      }
    end)
  end
end

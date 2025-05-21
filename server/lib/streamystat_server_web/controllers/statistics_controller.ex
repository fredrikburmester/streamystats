defmodule StreamystatServerWeb.StatisticsController do
  use StreamystatServerWeb, :controller
  alias StreamystatServer.Servers.Servers
  alias StreamystatServer.Statistics.Statistics
  alias StreamystatServer.Statistics.FavoriteActors
  require Logger

  # Helper functions
  defp get_user_id(conn) do
    conn.assigns[:current_user_id]
  end

  defp is_admin?(conn) do
    conn.assigns[:is_admin] || false
  end

  defp parse_limit(limit) when is_binary(limit) do
    case Integer.parse(limit) do
      {num, _} when num > 0 and num <= 100 -> num
      # Default to 10 if invalid
      _ -> 10
    end
  end

  defp parse_limit(limit) when is_integer(limit) do
    if limit > 0 and limit <= 100, do: limit, else: 10
  end

  defp parse_limit(_), do: 10

  defp parse_id(id) when is_binary(id) do
    case Integer.parse(id) do
      {num, _} -> num
      # Use invalid ID if parsing fails
      _ -> -1
    end
  end

  defp parse_id(id) when is_integer(id), do: id
  defp parse_id(_), do: -1

  def unwatched(conn, %{"server_id" => server_id} = params) do
    case Servers.get_server(server_id) do
      nil ->
        conn
        |> put_status(:not_found)
        |> put_view(StreamystatServerWeb.ErrorJSON)
        |> render("404.json", %{})

      server ->
        page = params["page"] || "1"
        per_page = params["per_page"] || "20"
        type = params["type"] || "Movie"

        {page, _} = Integer.parse(page)
        {per_page, _} = Integer.parse(per_page)

        result = Statistics.get_unwatched_items(server.id, type, page, per_page)

        render(conn, :unwatched,
          items: result.items,
          page: result.page,
          per_page: result.per_page,
          total_items: result.total_items,
          total_pages: result.total_pages
        )
    end
  end

  def get_favorite_actors(conn, %{"server_id" => server_id} = params) do
    try do
      user_id = get_user_id(conn)
      limit = Map.get(params, "limit", "5") |> parse_limit()

      # For admin users, we can optionally filter by another user_id
      target_user_id =
        if is_admin?(conn) && Map.has_key?(params, "user_id") do
          parse_id(params["user_id"])
        else
          user_id
        end

      favorite_actors = FavoriteActors.get_top_actors(server_id, target_user_id, limit)

      conn
      |> put_status(:ok)
      |> json(%{
        data: favorite_actors,
        count: length(favorite_actors)
      })
    rescue
      e ->
        conn
        |> put_status(:internal_server_error)
        |> json(%{error: "Failed to retrieve favorite actors: #{Exception.message(e)}"})
    end
  end
end

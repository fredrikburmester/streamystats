import { queryOptions } from "@tanstack/react-query";
import type { SearchResults } from "@/lib/db/search";

/** Whether one text is the other with more typed, so its results may stay. */
function isContinued(a: string, b: string): boolean {
  return a !== "" && b !== "" && (a.startsWith(b) || b.startsWith(a));
}

/**
 * The search box's request. The text is part of the key, so an answer can only
 * show for the text it belongs to, and a new text cancels the old request.
 */
export function globalSearchQuery({
  serverId,
  term,
}: {
  serverId: string;
  term: string;
}) {
  return queryOptions({
    queryKey: ["global-search", serverId, term],
    queryFn: async ({ signal }): Promise<SearchResults> => {
      const params = new URLSearchParams({ q: term, limit: "10" });
      const response = await fetch(`/api/search?${params}`, { signal });
      if (!response.ok) {
        throw new Error(`Search failed with status ${response.status}`);
      }
      const body: { data: SearchResults } = await response.json();
      return body.data;
    },
    enabled: term !== "",
    retry: false,
    // A server at home answers without the internet too
    networkMode: "always",
    staleTime: 30_000,
    placeholderData: (previous, previousQuery) => {
      const [, previousServerId, previousTerm] = previousQuery?.queryKey ?? [];
      return previousServerId === serverId &&
        isContinued(previousTerm ?? "", term)
        ? previous
        : undefined;
    },
  });
}

/** What the search box shows for the text in it. */
export function getSearchView({
  term,
  requestedTerm,
  results,
  isPlaceholder,
  isError,
}: {
  term: string;
  // The text of the request, which follows what is typed after a pause
  requestedTerm: string;
  results: SearchResults | undefined;
  isPlaceholder: boolean;
  isError: boolean;
}): "searching" | "results" | "empty" | "failed" {
  if (results && results.total > 0 && isContinued(term, requestedTerm)) {
    return "results";
  }
  if (term !== requestedTerm || isPlaceholder) return "searching";
  if (results) return "empty";
  return isError ? "failed" : "searching";
}

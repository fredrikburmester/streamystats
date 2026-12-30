import { useCallback, useEffect, useRef, useState } from "react";
import { useDebouncedCallback } from "use-debounce";
import type { useQueryParams } from "@/hooks/useQueryParams";
import { readUrlSearch } from "@/lib/url-search";

/**
 * The text of a table's search box, kept in step with `search` in the URL in
 * both directions.
 */
export function useUrlSearch({
  currentSearch,
  updateQueryParams,
}: {
  currentSearch: string;
  updateQueryParams: ReturnType<typeof useQueryParams>["updateQueryParams"];
}): [string, (value: string) => void] {
  const [searchInput, setSearchInput] = useState(currentSearch);
  const sent = useRef<string[]>([]);

  const send = useDebouncedCallback((value: string) => {
    sent.current.push(value);
    updateQueryParams({
      search: value || null,
      page: "1", // Reset to first page on search change
    });
  }, 500);

  useEffect(() => {
    const change = readUrlSearch({
      current: currentSearch,
      sent: sent.current,
    });
    sent.current = change.sent;
    if (!change.isOwn) {
      send.cancel();
      setSearchInput(currentSearch);
    }
  }, [currentSearch, send]);

  const changeSearchInput = useCallback(
    (value: string) => {
      setSearchInput(value);
      send(value);
    },
    [send],
  );

  return [searchInput, changeSearchInput];
}

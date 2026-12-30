import { useCallback, useEffect, useReducer, useRef } from "react";
import {
  canLoadOnScroll,
  createInfiniteList,
  infiniteListReducer,
} from "@/lib/infinite-list";

/**
 * Loads the next page when the element with `sentinelRef` scrolls into view.
 * `fetchPage` must keep its identity between renders. It ends the list with an
 * empty page, or with nothing, as an action does when its answer is a redirect.
 */
export function useInfiniteList<T>({
  initialItems,
  fetchPage,
}: {
  initialItems: T[];
  fetchPage: (offset: number) => Promise<T[] | null | undefined>;
}) {
  const [state, dispatch] = useReducer(
    infiniteListReducer<T>,
    initialItems,
    createInfiniteList<T>,
  );
  const lastRequest = useRef(0);
  const sentinelRef = useRef<HTMLDivElement>(null);

  const offset = state.items.length;
  const canLoad = canLoadOnScroll(state);

  const loadMore = useCallback(() => {
    lastRequest.current += 1;
    const request = lastRequest.current;
    dispatch({ type: "start", request });
    fetchPage(offset).then(
      (page) => dispatch({ type: "loaded", request, page: page ?? [] }),
      (error: unknown) => {
        console.error("Error fetching next page:", error);
        dispatch({ type: "failed", request });
      },
    );
  }, [fetchPage, offset]);

  const updateItems = useCallback((update: (items: T[]) => T[]) => {
    dispatch({ type: "update", update });
  }, []);

  useEffect(() => {
    dispatch({ type: "reset", items: initialItems });
  }, [initialItems]);

  useEffect(() => {
    if (!canLoad || !sentinelRef.current) return;

    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry?.isIntersecting) loadMore();
      },
      {
        root: null,
        rootMargin: "100px",
        threshold: 0.1,
      },
    );

    observer.observe(sentinelRef.current);

    return () => {
      observer.disconnect();
    };
  }, [canLoad, loadMore]);

  return {
    items: state.items,
    updateItems,
    sentinelRef,
    failed: state.failed,
    isLoading: state.request !== null,
    retry: loadMore,
  };
}

/**
 * State of a list that loads its next page when the end scrolls into view.
 * Kept apart from React so its rules can be tested without a browser.
 */
export interface InfiniteList<T> {
  items: T[];
  hasMore: boolean;
  /** The last page failed: only a retry may ask for it again. */
  failed: boolean;
  /** The request being waited for, if any. */
  request: number | null;
}

export type InfiniteListAction<T> =
  | { type: "reset"; items: T[] }
  | { type: "update"; update: (items: T[]) => T[] }
  | { type: "start"; request: number }
  | { type: "loaded"; request: number; page: T[] }
  | { type: "failed"; request: number };

export function createInfiniteList<T>(items: T[]): InfiniteList<T> {
  return { items, hasMore: true, failed: false, request: null };
}

export function infiniteListReducer<T>(
  state: InfiniteList<T>,
  action: InfiniteListAction<T>,
): InfiniteList<T> {
  switch (action.type) {
    case "reset":
      return createInfiniteList(action.items);
    case "update":
      return { ...state, items: action.update(state.items) };
    case "start":
      return state.request === null
        ? { ...state, request: action.request }
        : state;
    case "loaded":
      // A page asked for before the list was replaced belongs to the old one.
      if (state.request !== action.request) return state;
      return {
        items: [...state.items, ...action.page],
        hasMore: action.page.length > 0,
        failed: false,
        request: null,
      };
    case "failed":
      if (state.request !== action.request) return state;
      return { ...state, failed: true, request: null };
  }
}

/**
 * Whether reaching the end may load the next page. Not after a failure: the
 * end is still in view then, so it would ask again without a pause.
 */
export function canLoadOnScroll<T>(state: InfiniteList<T>): boolean {
  return state.hasMore && !state.failed && state.request === null;
}

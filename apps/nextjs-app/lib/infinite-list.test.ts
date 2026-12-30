import { describe, expect, test } from "bun:test";
import {
  canLoadOnScroll,
  createInfiniteList,
  type InfiniteList,
  infiniteListReducer,
} from "./infinite-list";

function start(state: InfiniteList<string>, request: number) {
  return infiniteListReducer(state, { type: "start", request });
}

function load(state: InfiniteList<string>, request: number, page: string[]) {
  return infiniteListReducer(state, { type: "loaded", request, page });
}

function fail(state: InfiniteList<string>, request: number) {
  return infiniteListReducer(state, { type: "failed", request });
}

describe("infinite list", () => {
  test("goes on loading while the end is in view, until an empty page", () => {
    const pages = [["b"], ["c"], []];
    let state = createInfiniteList(["a"]);
    let requests = 0;
    while (canLoadOnScroll(state)) {
      requests += 1;
      state = load(start(state, requests), requests, pages[requests - 1]);
    }

    expect(requests).toBe(3);
    expect(state.items).toEqual(["a", "b", "c"]);
    expect(state.failed).toBe(false);
  });

  test("asks once when a page fails, however long the end stays in view", () => {
    let state = createInfiniteList(["a"]);
    let requests = 0;
    while (canLoadOnScroll(state) && requests < 100) {
      requests += 1;
      state = fail(start(state, requests), requests);
    }

    expect(requests).toBe(1);
    expect(state).toMatchObject({ items: ["a"], failed: true, hasMore: true });
  });

  test("a retry that works goes on as before", () => {
    const failed = fail(start(createInfiniteList(["a"]), 1), 1);
    const retrying = start(failed, 2);
    // The message stays up meanwhile, so the list doesn't jump.
    expect(retrying).toMatchObject({ failed: true, request: 2 });
    expect(canLoadOnScroll(retrying)).toBe(false);

    const state = load(retrying, 2, ["b"]);
    expect(state).toMatchObject({ items: ["a", "b"], failed: false });
    expect(canLoadOnScroll(state)).toBe(true);
  });

  test("a retry that fails stops again", () => {
    const failed = fail(start(createInfiniteList(["a"]), 1), 1);
    const state = fail(start(failed, 2), 2);
    expect(state).toMatchObject({ failed: true, request: null });
    expect(canLoadOnScroll(state)).toBe(false);
  });

  test("drops the answers to requests from before the list was replaced", () => {
    const loading = start(createInfiniteList(["old"]), 1);
    const replaced = infiniteListReducer(loading, {
      type: "reset",
      items: ["new"],
    });
    expect(canLoadOnScroll(replaced)).toBe(true);
    expect(load(replaced, 1, ["old 2"])).toEqual(replaced);
    expect(fail(replaced, 1)).toEqual(replaced);

    const reloading = start(replaced, 2);
    expect(load(reloading, 1, [])).toEqual(reloading);
    expect(load(reloading, 2, ["new 2"]).items).toEqual(["new", "new 2"]);
  });

  test("has one request at a time", () => {
    const loading = start(createInfiniteList(["a"]), 1);
    expect(start(loading, 2)).toEqual(loading);
    expect(canLoadOnScroll(loading)).toBe(false);
  });

  test("an item can be removed while a page loads", () => {
    const loading = start(createInfiniteList(["a", "b"]), 1);
    const removed = infiniteListReducer(loading, {
      type: "update",
      update: (items) => items.filter((item) => item !== "a"),
    });
    expect(load(removed, 1, ["c"]).items).toEqual(["b", "c"]);
  });
});

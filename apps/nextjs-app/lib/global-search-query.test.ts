import { afterEach, describe, expect, mock, test } from "bun:test";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import type { SearchResults } from "@/lib/db/search";
import { getSearchView, globalSearchQuery } from "./global-search-query";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

function answer(title?: string): SearchResults {
  return {
    items: title
      ? [{ id: title, type: "item", title, href: `/library/${title}` }]
      : [],
    users: [],
    watchlists: [],
    activities: [],
    sessions: [],
    actors: [],
    total: title ? 1 : 0,
  };
}

/** Requests that wait until the test answers them. */
function holdRequests() {
  const requests = new Map<
    string,
    { signal: AbortSignal; respond: (response: Response) => void }
  >();
  const hold = (url: string, init: { signal: AbortSignal }) =>
    new Promise<Response>((resolve) => {
      const term = new URL(url, "http://localhost").searchParams.get("q") ?? "";
      requests.set(term, { signal: init.signal, respond: resolve });
    });
  globalThis.fetch = Object.assign(mock(hold), {
    preconnect: realFetch.preconnect,
  });
  return requests;
}

function searchBox() {
  const client = new QueryClient();
  const observer = new QueryObserver(
    client,
    globalSearchQuery({ serverId: "1", term: "" }),
  );
  observer.subscribe(() => {});
  let current = "";
  return {
    type(term: string, serverId = "1") {
      current = term;
      observer.setOptions(globalSearchQuery({ serverId, term }));
    },
    titles: () =>
      observer.getCurrentResult().data?.items.map((item) => item.title),
    view(term = current) {
      const result = observer.getCurrentResult();
      return getSearchView({
        term,
        requestedTerm: current,
        results: result.data,
        isPlaceholder: result.isPlaceholderData,
        isError: result.isError,
      });
    },
  };
}

describe("global search box", () => {
  test("a new text cancels the old request, whose answer never shows", async () => {
    const requests = holdRequests();
    const box = searchBox();
    box.type("ho");
    box.type("house");
    expect(requests.get("ho")?.signal.aborted).toBe(true);
    expect(requests.get("house")?.signal.aborted).toBe(false);

    requests.get("house")?.respond(Response.json({ data: answer("House") }));
    await Bun.sleep(5);
    requests.get("ho")?.respond(Response.json({ data: answer("Ho") }));
    await Bun.sleep(5);
    expect(box.titles()).toEqual(["House"]);
    expect(box.view()).toBe("results");
  });

  test("says there are no results only once the answer says so", async () => {
    const requests = holdRequests();
    const box = searchBox();
    // Typed, and the request is still to come
    expect(box.view("zzz")).toBe("searching");
    box.type("zzz");
    expect(box.view()).toBe("searching");
    requests.get("zzz")?.respond(Response.json({ data: answer() }));
    await Bun.sleep(5);
    expect(box.view()).toBe("empty");
    expect(box.view("zzzz")).toBe("searching");
  });

  test("a failed search is not an empty one", async () => {
    const requests = holdRequests();
    const box = searchBox();
    box.type("house");
    requests.get("house")?.respond(new Response(null, { status: 500 }));
    await Bun.sleep(5);
    expect(box.view()).toBe("failed");
  });

  test("results stay while more is typed, but not for another text", async () => {
    const requests = holdRequests();
    const box = searchBox();
    box.type("hou");
    requests.get("hou")?.respond(Response.json({ data: answer("House") }));
    await Bun.sleep(5);
    box.type("house");
    expect(box.view()).toBe("results");
    expect(box.view("dragon")).toBe("searching");
    box.type("dragon");
    expect(box.view()).toBe("searching");
  });

  test("results don't stay for another server", async () => {
    const requests = holdRequests();
    const box = searchBox();
    box.type("house");
    requests.get("house")?.respond(Response.json({ data: answer("House") }));
    await Bun.sleep(5);
    expect(box.view()).toBe("results");
    box.type("house", "2");
    expect(box.titles()).toBeUndefined();
    expect(box.view()).toBe("searching");
  });
});

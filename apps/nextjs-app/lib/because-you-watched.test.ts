import { describe, expect, test } from "bun:test";
import { groupBecauseYouWatched } from "./because-you-watched";

const card = (id: string) => ({ id, name: `Title ${id}` });

describe("groupBecauseYouWatched", () => {
  test("orders each recommendation's sources by similarity", () => {
    const result = groupBecauseYouWatched({
      matches: [
        { recommendationId: "rec-1", sourceId: "a", similarity: 0.4 },
        { recommendationId: "rec-1", sourceId: "b", similarity: 0.9 },
        { recommendationId: "rec-2", sourceId: "a", similarity: 0.7 },
      ],
      cards: [card("a"), card("b")],
      perRecommendation: 3,
    });

    expect(result.get("rec-1")?.map((source) => source.id)).toEqual(["b", "a"]);
    expect(result.get("rec-2")?.map((source) => source.id)).toEqual(["a"]);
  });

  test("keeps at most perRecommendation distinct sources", () => {
    const result = groupBecauseYouWatched({
      matches: [
        { recommendationId: "rec", sourceId: "a", similarity: 0.9 },
        { recommendationId: "rec", sourceId: "a", similarity: 0.9 },
        { recommendationId: "rec", sourceId: "b", similarity: 0.8 },
        { recommendationId: "rec", sourceId: "c", similarity: 0.7 },
      ],
      cards: [card("a"), card("b"), card("c")],
      perRecommendation: 2,
    });

    expect(result.get("rec")?.map((source) => source.id)).toEqual(["a", "b"]);
  });

  test("breaks similarity ties by source id so the order is stable", () => {
    const result = groupBecauseYouWatched({
      matches: [
        { recommendationId: "rec", sourceId: "z", similarity: 0.5 },
        { recommendationId: "rec", sourceId: "m", similarity: 0.5 },
      ],
      cards: [card("z"), card("m")],
      perRecommendation: 3,
    });

    expect(result.get("rec")?.map((source) => source.id)).toEqual(["m", "z"]);
  });

  test("skips self matches, unknown cards and non-finite scores", () => {
    const result = groupBecauseYouWatched({
      matches: [
        { recommendationId: "rec", sourceId: "rec", similarity: 1 },
        { recommendationId: "rec", sourceId: "missing", similarity: 0.9 },
        { recommendationId: "rec", sourceId: "nan", similarity: Number.NaN },
        { recommendationId: "rec", sourceId: "a", similarity: 0.3 },
        { recommendationId: "other", sourceId: "missing", similarity: 0.9 },
      ],
      cards: [card("rec"), card("nan"), card("a")],
      perRecommendation: 3,
    });

    expect(result.get("rec")?.map((source) => source.id)).toEqual(["a"]);
    expect(result.has("other")).toBe(false);
  });
});

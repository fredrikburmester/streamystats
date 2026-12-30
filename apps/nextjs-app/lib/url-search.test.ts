import { describe, expect, test } from "bun:test";
import { readUrlSearch } from "./url-search";

describe("readUrlSearch", () => {
  test("a change from elsewhere is not the box's own", () => {
    expect(readUrlSearch({ current: "dragon", sent: [] })).toEqual({
      isOwn: false,
      sent: [],
    });
    expect(readUrlSearch({ current: "", sent: ["house"] })).toEqual({
      isOwn: false,
      sent: [],
    });
  });

  test("the box's own text keeps what was typed after it", () => {
    expect(readUrlSearch({ current: "ho", sent: ["ho", "house"] })).toEqual({
      isOwn: true,
      sent: ["house"],
    });
  });

  test("a text the URL skipped is dropped", () => {
    expect(readUrlSearch({ current: "house", sent: ["ho", "house"] })).toEqual({
      isOwn: true,
      sent: [],
    });
  });
});

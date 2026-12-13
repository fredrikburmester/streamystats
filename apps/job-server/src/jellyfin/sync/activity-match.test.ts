import { describe, expect, test } from "bun:test";
import { findActivityIndex } from "./activity-match";

describe("findActivityIndex", () => {
  // Jellyfin sends ActivityLogEntry.Id as a number; the DB stores it as text.
  const page = [{ Id: 30307 }, { Id: 30306 }, { Id: 30305 }, { Id: 30304 }];

  test("finds a numeric API id from the stored text id", () => {
    expect(findActivityIndex(page, "30305")).toBe(2);
  });

  test("still matches string ids", () => {
    expect(findActivityIndex([{ Id: "30305" }], "30305")).toBe(0);
  });

  test("returns -1 when the id is not on the page", () => {
    expect(findActivityIndex(page, "1")).toBe(-1);
  });
});

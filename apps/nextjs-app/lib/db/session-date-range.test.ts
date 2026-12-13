import { describe, expect, test } from "bun:test";
import { toSessionDateRange } from "./session-date-range";

describe("toSessionDateRange", () => {
  test("returns no bounds when no dates are given", () => {
    expect(toSessionDateRange({})).toEqual({
      start: undefined,
      end: undefined,
    });
  });

  test("covers whole UTC days for bare dates", () => {
    const { start, end } = toSessionDateRange({
      startDate: "2026-01-01",
      endDate: "2026-12-31",
    });
    expect(start?.toISOString()).toBe("2026-01-01T00:00:00.000Z");
    expect(end?.toISOString()).toBe("2026-12-31T23:59:59.999Z");
  });

  test("keeps full timestamps as given", () => {
    const { start } = toSessionDateRange({
      startDate: "2026-06-01T12:30:00.000Z",
    });
    expect(start?.toISOString()).toBe("2026-06-01T12:30:00.000Z");
  });

  test("rejects invalid dates", () => {
    expect(() => toSessionDateRange({ endDate: "this year" })).toThrow(
      "Invalid date: this year",
    );
  });
});

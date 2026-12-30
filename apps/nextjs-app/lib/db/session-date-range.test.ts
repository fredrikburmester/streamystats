import { describe, expect, test } from "bun:test";
import { toSessionDateRange } from "./session-date-range";

describe("toSessionDateRange", () => {
  test("returns no bounds when no dates are given", () => {
    expect(toSessionDateRange({ timezone: "Etc/UTC" })).toEqual({
      start: undefined,
      end: undefined,
    });
  });

  test("covers whole days in the time zone for bare dates", () => {
    const { start, end } = toSessionDateRange({
      startDate: "2026-01-01",
      endDate: "2026-07-31",
      timezone: "Europe/Stockholm",
    });
    expect(start?.toISOString()).toBe("2025-12-31T23:00:00.000Z");
    expect(end?.toISOString()).toBe("2026-07-31T21:59:59.999Z");
  });

  test("keeps full timestamps as given", () => {
    const { start } = toSessionDateRange({
      startDate: "2026-06-01T12:30:00.000Z",
      timezone: "Europe/Stockholm",
    });
    expect(start?.toISOString()).toBe("2026-06-01T12:30:00.000Z");
  });

  test("rejects invalid dates", () => {
    expect(() =>
      toSessionDateRange({ endDate: "this year", timezone: "Etc/UTC" }),
    ).toThrow("Invalid date: this year");
  });
});

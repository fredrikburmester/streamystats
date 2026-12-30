import { afterEach, expect, test } from "bun:test";
import { format } from "date-fns";
import { parseRangeDay } from "./dates";

const originalZone = process.env.TZ;
afterEach(() => {
  if (originalZone === undefined) delete process.env.TZ;
  else process.env.TZ = originalZone;
});

test.each(["Europe/Stockholm", "Etc/UTC", "America/Los_Angeles"])(
  "a range keeps its first and last day in %s",
  (zone) => {
    process.env.TZ = zone;
    const day = (value: string) => format(parseRangeDay(value), "yyyy-MM-dd");
    expect(day("2026-12-23")).toBe("2026-12-23");
    expect(day("2026-12-30T23:59:59.999Z")).toBe("2026-12-30");
  },
);

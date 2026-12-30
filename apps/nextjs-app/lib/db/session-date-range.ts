import { fromZonedTime } from "date-fns-tz";

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

function parseBound(value: string, time: string, timezone: string): Date {
  // A bare date covers the whole day where the server is, so an end date of
  // 2026-12-31 still includes sessions started that evening.
  const date = DATE_ONLY.test(value)
    ? fromZonedTime(`${value}T${time}`, timezone)
    : new Date(value);
  if (Number.isNaN(date.getTime())) {
    throw new Error(`Invalid date: ${value}`);
  }
  return date;
}

export function toSessionDateRange({
  startDate,
  endDate,
  timezone,
}: {
  startDate?: string;
  endDate?: string;
  timezone: string;
}): { start?: Date; end?: Date } {
  return {
    start: startDate
      ? parseBound(startDate, "00:00:00.000", timezone)
      : undefined,
    end: endDate ? parseBound(endDate, "23:59:59.999", timezone) : undefined,
  };
}

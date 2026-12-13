const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

function parseBound(value: string, endOfDay: boolean): Date {
  // A bare date covers the whole UTC day, so an end date of 2026-12-31
  // still includes sessions started that evening.
  const date = DATE_ONLY.test(value)
    ? new Date(`${value}T${endOfDay ? "23:59:59.999" : "00:00:00.000"}Z`)
    : new Date(value);
  if (Number.isNaN(date.getTime())) {
    throw new Error(`Invalid date: ${value}`);
  }
  return date;
}

export function toSessionDateRange({
  startDate,
  endDate,
}: {
  startDate?: string;
  endDate?: string;
}): { start?: Date; end?: Date } {
  return {
    start: startDate ? parseBound(startDate, false) : undefined,
    end: endDate ? parseBound(endDate, true) : undefined,
  };
}

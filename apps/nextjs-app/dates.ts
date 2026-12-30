import { parseISO } from "date-fns";

/**
 * The chosen day of a range, whose start and end come as dates or timestamps.
 * Read as a moment, a day can be the one before or after in the browser's zone.
 */
export const parseRangeDay = (value: string): Date =>
  parseISO(value.slice(0, 10));

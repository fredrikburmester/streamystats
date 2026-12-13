import {
  filterFn_arrIncludes,
  filterFn_equals,
  filterFn_includesString,
  filterFn_inDateRange,
  filterFn_inNumberRange,
  filterFn_weakEquals,
  sortFn_alphanumeric,
  sortFn_datetime,
  sortFn_text,
} from "@tanstack/react-table";

// TanStack Table v9 no longer bundles its built-in functions. Columns with an
// "auto" filter or sort pick one of these by name from the value type, so
// registering them keeps the behaviour our tables had on v8.
export const autoFilterFns = {
  arrIncludes: filterFn_arrIncludes,
  equals: filterFn_equals,
  includesString: filterFn_includesString,
  inDateRange: filterFn_inDateRange,
  inNumberRange: filterFn_inNumberRange,
  weakEquals: filterFn_weakEquals,
};

export const autoSortFns = {
  alphanumeric: sortFn_alphanumeric,
  datetime: sortFn_datetime,
  text: sortFn_text,
};

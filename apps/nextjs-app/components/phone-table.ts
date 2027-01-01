/**
 * Classes for a table cell on phones, where a row is one main cell that also
 * shows what matters from the other columns, so those are hidden. Kept in
 * components, since Tailwind doesn't look for classes in lib.
 */
export const phoneCellClass = ({
  columnId,
  main,
  keep = [],
}: {
  columnId: string;
  main: string;
  keep?: string[];
}): string => {
  // Zero max width makes long text wrap or truncate instead of widening the table
  if (columnId === main)
    return "max-md:w-full max-md:max-w-0 max-md:p-3 md:max-xl:min-w-64";
  return keep.includes(columnId) ? "max-md:px-3" : "max-md:hidden";
};

"use client";

import {
  type ColumnDef,
  type ColumnFiltersState,
  type ColumnVisibilityState,
  columnFilteringFeature,
  columnSizingFeature,
  columnVisibilityFeature,
  createFilteredRowModel,
  createPaginatedRowModel,
  flexRender,
  rowPaginationFeature,
  rowSelectionFeature,
  rowSortingFeature,
  type SortingState,
  tableFeatures,
  useTable,
} from "@tanstack/react-table";
import { ArrowDown, ArrowUp, ArrowUpDown, ChevronDown } from "lucide-react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import * as React from "react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useQueryParams } from "@/hooks/useQueryParams";
import { useUrlSearch } from "@/hooks/useUrlSearch";
import { autoFilterFns } from "@/lib/table-features";
import type {
  ItemWatchStats,
  ItemWatchStatsResponse,
  Library,
  ServerPublic,
} from "@/lib/types";
import { formatDuration } from "@/lib/utils";
import { Poster } from "../dashboard/Poster";
import LibraryDropdown from "./LibraryDropdown";

// Kept outside the component so the table gets the same features object on
// every render, as v9 expects.
const features = tableFeatures({
  columnFilteringFeature,
  columnSizingFeature,
  columnVisibilityFeature,
  rowPaginationFeature,
  rowSelectionFeature,
  rowSortingFeature,
  filteredRowModel: createFilteredRowModel(),
  paginatedRowModel: createPaginatedRowModel(),
  filterFns: autoFilterFns,
});

// Phones only have room for the name column, so the others are left out there
// and sorting moves from their headers to a menu.
const SORT_OPTIONS = [
  { id: "name", label: "Name" },
  { id: "total_watch_time", label: "Total Watch Time" },
  { id: "watch_count", label: "Watch Count" },
  { id: "official_rating", label: "Rating" },
  { id: "community_rating", label: "User Rating" },
  { id: "runtime", label: "Runtime" },
  { id: "genres", label: "Genres" },
];

const phoneCellClass = (columnId: string) =>
  columnId === "name" ? "max-md:p-3" : "max-md:hidden";

export interface ItemWatchStatsTableProps {
  server: ServerPublic;
  data: ItemWatchStatsResponse;
  libraries: Library[];
}

export function ItemWatchStatsTable({
  server,
  data,
  libraries,
}: ItemWatchStatsTableProps) {
  const searchParams = useSearchParams();
  const { updateQueryParams } = useQueryParams();

  // Get current values from URL query params
  const currentPage = Number(searchParams.get("page") || "1");
  const currentSearch = searchParams.get("search") || "";
  const currentSortBy = searchParams.get("sort_by") || "";
  const currentSortOrder = searchParams.get("sort_order") || "";

  const [searchInput, setSearchInput] = useUrlSearch({
    currentSearch,
    updateQueryParams,
  });

  const [columnFilters, setColumnFilters] = React.useState<ColumnFiltersState>(
    [],
  );
  const [columnVisibility, setColumnVisibility] =
    React.useState<ColumnVisibilityState>({});

  // Create sorting state based on URL parameters
  const sorting: SortingState = currentSortBy
    ? [{ id: currentSortBy, desc: currentSortOrder === "desc" }]
    : [];

  const handleSortChange = (columnId: string) => {
    if (currentSortBy !== columnId) {
      // New column, default to ascending
      updateQueryParams({
        sort_by: columnId,
        sort_order: "asc",
      });
    } else {
      // Same column, toggle direction
      updateQueryParams({
        sort_order: currentSortOrder === "asc" ? "desc" : "asc",
      });
    }
  };

  const handlePageChange = (newPage: number) => {
    updateQueryParams({
      page: newPage.toString(),
    });
  };

  const columns: ColumnDef<typeof features, ItemWatchStats>[] = [
    {
      accessorFn: (row) => row.item.name,
      id: "name",
      header: () => (
        <Button variant="ghost" onClick={() => handleSortChange("name")}>
          Name
          <ArrowUpDown className="ml-2 h-4 w-4" />
        </Button>
      ),
      cell: ({ row }) => (
        <Link
          href={`/servers/${server.id}/library/${row.original.item.id}`}
          className="flex flex-row items-center gap-3 md:gap-4 group"
        >
          <div className="shrink-0 rounded overflow-hidden transition-transform duration-200">
            <Poster item={row.original.item} server={server} />
          </div>
          <div className="min-w-0">
            <p className="capitalize transition-colors duration-200 group-hover:text-primary max-md:line-clamp-2">
              {row.getValue("name")}
            </p>
            <p className="text-sm text-muted-foreground">
              {row.original.item.type}
              {row.original.item.productionYear &&
                ` • ${row.original.item.productionYear}`}
              {row.original.item.seriesName &&
                ` • ${row.original.item.seriesName}`}
              {row.original.item.seasonName &&
                ` • ${row.original.item.seasonName}`}
            </p>
            <p className="text-sm md:hidden">
              {row.original.watch_count > 0
                ? `${formatDuration(row.original.total_watch_time)} • ${row.original.watch_count} ${row.original.watch_count === 1 ? "play" : "plays"}`
                : "Not watched"}
            </p>
          </div>
        </Link>
      ),
      size: 320,
      minSize: 220,
      maxSize: 400,
    },
    {
      accessorKey: "total_watch_time",
      header: () => (
        <Button
          variant="ghost"
          onClick={() => handleSortChange("total_watch_time")}
        >
          Total Watch Time
          <ArrowUpDown className="ml-2 h-4 w-4" />
        </Button>
      ),
      cell: ({ row }) => {
        const totalWatchTime = row.getValue("total_watch_time") as number;
        const formatted = formatDuration(totalWatchTime);
        return <div className="text-left font-medium">{formatted}</div>;
      },
      size: 120,
      minSize: 80,
      maxSize: 160,
    },
    {
      accessorKey: "watch_count",
      header: () => (
        <Button variant="ghost" onClick={() => handleSortChange("watch_count")}>
          Watch Count
          <ArrowUpDown className="ml-2 h-4 w-4" />
        </Button>
      ),
      cell: ({ row }) => (
        <div className="text-left font-medium">
          {row.getValue("watch_count")}
        </div>
      ),
      size: 80,
      minSize: 60,
      maxSize: 100,
    },
    {
      accessorFn: (row) => row.item.officialRating,
      id: "official_rating",
      header: () => (
        <Button
          variant="ghost"
          onClick={() => handleSortChange("official_rating")}
        >
          Rating
          <ArrowUpDown className="ml-2 h-4 w-4" />
        </Button>
      ),
      cell: ({ row }) => (
        <div className="text-left">
          {row.original.item.officialRating || "-"}
        </div>
      ),
      size: 80,
      minSize: 60,
      maxSize: 100,
    },
    {
      accessorFn: (row) => row.item.communityRating,
      id: "community_rating",
      header: () => (
        <Button
          variant="ghost"
          onClick={() => handleSortChange("community_rating")}
        >
          User Rating
          <ArrowUpDown className="ml-2 h-4 w-4" />
        </Button>
      ),
      cell: ({ row }) => (
        <div className="text-left">
          {row.original.item.communityRating
            ? `${row.original.item.communityRating.toFixed(1)}★`
            : "-"}
        </div>
      ),
      size: 100,
      minSize: 80,
      maxSize: 120,
    },
    {
      accessorFn: (row) => row.item.runtimeTicks,
      id: "runtime",
      header: () => (
        <Button variant="ghost" onClick={() => handleSortChange("runtime")}>
          Runtime
          <ArrowUpDown className="ml-2 h-4 w-4" />
        </Button>
      ),
      cell: ({ row }) => {
        const ticks = Number(row.original.item.runtimeTicks);
        if (!ticks) return <div className="text-left">-</div>;
        const totalSeconds = Math.floor(ticks / 10000000);
        const hours = Math.floor(totalSeconds / 3600);
        const minutes = Math.floor((totalSeconds % 3600) / 60);
        return (
          <div className="text-left">
            {hours ? `${hours}h ${minutes}m` : `${minutes}m`}
          </div>
        );
      },
      size: 90,
      minSize: 70,
      maxSize: 110,
    },
    {
      accessorFn: (row) => row.item.genres,
      id: "genres",
      header: () => (
        <Button variant="ghost" onClick={() => handleSortChange("genres")}>
          Genres
          <ArrowUpDown className="ml-2 h-4 w-4" />
        </Button>
      ),
      cell: ({ row }) => (
        <div className="text-left">
          {Array.isArray(row.original.item.genres) &&
          row.original.item.genres.length > 0
            ? row.original.item.genres.join(", ")
            : "-"}
        </div>
      ),
      size: 180,
      minSize: 120,
      maxSize: 240,
    },
  ];

  const table = useTable({
    features,
    data: data?.data || [],
    columns,
    onColumnFiltersChange: setColumnFilters,
    onColumnVisibilityChange: setColumnVisibility,
    state: {
      columnFilters,
      columnVisibility,
      sorting,
    },
    manualPagination: true,
    manualSorting: true,
    pageCount: data?.total_pages || -1,
  });

  return (
    <div id="library-items" className="w-full scroll-mt-20">
      <div className="flex flex-wrap items-center justify-start py-4 gap-2">
        <Input
          placeholder="Search items..."
          value={searchInput}
          onChange={(event) => setSearchInput(event.target.value)}
          className="w-full md:max-w-sm mr-auto"
        />
        <LibraryDropdown libraries={libraries} />
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="outline" className="flex-1 md:hidden">
              Sort <ArrowUpDown className="ml-2 h-4 w-4" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {SORT_OPTIONS.map((option) => (
              <DropdownMenuItem
                key={option.id}
                className="justify-between"
                onSelect={() => handleSortChange(option.id)}
              >
                {option.label}
                {currentSortBy === option.id &&
                  (currentSortOrder === "desc" ? <ArrowDown /> : <ArrowUp />)}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="outline" className="hidden md:inline-flex">
              Columns <ChevronDown className="ml-2 h-4 w-4" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {table
              .getAllColumns()
              .filter((column) => column.getCanHide())
              .map((column) => {
                return (
                  <DropdownMenuCheckboxItem
                    key={column.id}
                    className="capitalize"
                    checked={column.getIsVisible()}
                    onCheckedChange={(value) =>
                      column.toggleVisibility(!!value)
                    }
                  >
                    {column.id}
                  </DropdownMenuCheckboxItem>
                );
              })}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      <div className="rounded-md border">
        <Table>
          <TableHeader>
            {table.getHeaderGroups().map((headerGroup) => (
              <TableRow key={headerGroup.id} className="max-md:hidden">
                {headerGroup.headers.map((header) => {
                  return (
                    <TableHead key={header.id}>
                      {header.isPlaceholder
                        ? null
                        : flexRender(
                            header.column.columnDef.header,
                            header.getContext(),
                          )}
                    </TableHead>
                  );
                })}
              </TableRow>
            ))}
          </TableHeader>
          <TableBody>
            {table.getRowModel().rows?.length ? (
              table.getRowModel().rows.map((row) => (
                <TableRow
                  key={row.id}
                  data-state={row.getIsSelected() && "selected"}
                >
                  {row.getVisibleCells().map((cell) => (
                    <TableCell
                      key={cell.id}
                      className={phoneCellClass(cell.column.id)}
                    >
                      {flexRender(
                        cell.column.columnDef.cell,
                        cell.getContext(),
                      )}
                    </TableCell>
                  ))}
                </TableRow>
              ))
            ) : (
              <TableRow>
                <TableCell
                  colSpan={columns.length}
                  className="h-24 text-center"
                >
                  No results.
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      </div>
      <div className="flex items-center justify-between space-x-2 py-4">
        <div>
          <p className="text-sm text-neutral-500">
            {((data?.page || 0) - 1) * 20 + 1} -{" "}
            {((data?.page || 0) - 1) * 20 + (data?.data.length || 0)} of{" "}
            {data?.total_items} results.
          </p>
        </div>
        <div className="space-x-2">
          <Button
            variant="outline"
            size="sm"
            onClick={() => handlePageChange(currentPage - 1)}
            disabled={currentPage <= 1}
          >
            Previous
          </Button>
          <Button
            disabled={currentPage >= (data?.total_pages || 1)}
            variant="outline"
            size="sm"
            onClick={() => handlePageChange(currentPage + 1)}
          >
            Next
          </Button>
        </div>
      </div>
    </div>
  );
}

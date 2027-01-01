"use client";

import { ArrowUpDown, Loader2, Search, Users, X } from "lucide-react";
import { memo, useEffect, useRef, useState } from "react";
import { TableSortMenu } from "@/components/TableSortMenu";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import type { ItemUserStats } from "@/lib/db/items";
import { formatDateUS, formatDuration } from "@/lib/utils";
import { useServerTimezone } from "@/providers/ServerTimezoneProvider";

interface ViewerDetailsDialogProps {
  isOpen: boolean;
  onOpenChange: (open: boolean) => void;
  itemId: string;
  serverId: number;
}

type SortBy =
  | "watchCount"
  | "totalWatchTime"
  | "completionRate"
  | "lastWatched"
  | "userName";
type SortOrder = "asc" | "desc";
const SORT_OPTIONS: { id: SortBy; label: string }[] = [
  { id: "userName", label: "Username" },
  { id: "watchCount", label: "Plays" },
  { id: "totalWatchTime", label: "Time Watched" },
  { id: "completionRate", label: "Completion" },
  { id: "lastWatched", label: "Last Watched" },
];

enum CompletionState {
  all = "all",
  completed = "completed",
  partial = "partial",
  minimal = "minimal",
}

interface ApiResponse {
  data: ItemUserStats[];
  pagination: {
    page: number;
    pageSize: number;
    total: number;
    totalPages: number;
  };
}

function getCompletionBadgeVariant(
  completionRate: number,
): "default" | "secondary" | "outline" {
  if (completionRate >= 90) return "default";
  if (completionRate >= 50) return "secondary";
  return "outline";
}

// Only memoize the row component to prevent unnecessary re-renders of individual rows
const ViewerRow = memo(({ viewer }: { viewer: ItemUserStats }) => {
  const timezone = useServerTimezone();
  return (
    <TableRow className="hover:bg-muted/30">
      <TableCell className="font-medium max-md:w-full max-md:max-w-0 max-md:px-3">
        <p className="truncate">{viewer.user.name}</p>
        <p className="text-xs font-normal text-muted-foreground md:hidden">
          {viewer.watchCount} {viewer.watchCount === 1 ? "play" : "plays"} •{" "}
          {formatDuration(viewer.totalWatchTime)}
        </p>
        <p className="text-xs font-normal text-muted-foreground md:hidden">
          {formatDateUS(viewer.lastWatched, timezone)}
        </p>
      </TableCell>
      <TableCell className="text-center font-semibold max-md:hidden">
        {viewer.watchCount}
      </TableCell>
      <TableCell className="max-md:hidden">
        {formatDuration(viewer.totalWatchTime)}
      </TableCell>
      <TableCell>
        <Badge variant={getCompletionBadgeVariant(viewer.completionRate)}>
          {viewer.completionRate.toFixed(1)}%
        </Badge>
      </TableCell>
      <TableCell className="text-sm text-muted-foreground max-md:hidden">
        {formatDateUS(viewer.lastWatched, timezone)}
      </TableCell>
    </TableRow>
  );
});
ViewerRow.displayName = "ViewerRow";

function SortHeader({
  field,
  label,
  onSort,
}: {
  field: SortBy;
  label: string;
  onSort: (field: SortBy) => void;
}) {
  return (
    <TableHead>
      <Button variant="ghost" onClick={() => onSort(field)}>
        {label}
        <ArrowUpDown className="ml-2 h-4 w-4" />
      </Button>
    </TableHead>
  );
}

export function ViewerDetailsDialog({
  isOpen,
  onOpenChange,
  itemId,
  serverId,
}: ViewerDetailsDialogProps) {
  const [sortBy, setSortBy] = useState<SortBy>("lastWatched");
  const [sortOrder, setSortOrder] = useState<SortOrder>("desc");
  const [searchQuery, setSearchQuery] = useState("");
  const [completion, setCompletion] = useState<CompletionState>(
    CompletionState.all,
  );
  const [currentPage, setCurrentPage] = useState(1);
  const [pageSize] = useState(20);

  const [apiData, setApiData] = useState<ApiResponse | null>(null);
  const [isLoading, setIsLoading] = useState(true);

  const searchInputRef = useRef<HTMLInputElement>(null);
  const wasSearchFocused = useRef(false);

  const handleSort = (field: SortBy) => {
    if (sortBy === field) {
      setSortOrder(sortOrder === "asc" ? "desc" : "asc");
    } else {
      setSortBy(field);
      setSortOrder("desc");
    }
    setCurrentPage(1);
  };

  useEffect(() => {
    if (!isLoading && wasSearchFocused.current && searchInputRef.current) {
      searchInputRef.current.focus();
      wasSearchFocused.current = false;
    }
  }, [isLoading]);

  useEffect(() => {
    if (!isOpen) return;

    const fetchViewers = async () => {
      // Track if search input is focused before we start loading
      wasSearchFocused.current =
        document.activeElement === searchInputRef.current;

      setIsLoading(true);
      try {
        const params = new URLSearchParams({
          page: currentPage.toString(),
          pageSize: pageSize.toString(),
          search: searchQuery,
          sortBy,
          completion,
          sortOrder,
        });

        const response = await fetch(
          `/api/servers/${serverId}/items/${itemId}/viewers?${params}`,
          { method: "GET" },
        );

        if (!response.ok) {
          throw new Error("Failed to fetch viewers");
        }

        const data: ApiResponse = await response.json();
        setApiData(data);
      } catch (error) {
        console.error("Error fetching viewers from API: ", error);
      } finally {
        setIsLoading(false);
      }
    };

    const debounceTimer = setTimeout(fetchViewers, 300);
    return () => clearTimeout(debounceTimer);
  }, [
    isOpen,
    currentPage,
    pageSize,
    searchQuery,
    completion,
    sortBy,
    sortOrder,
    itemId,
    serverId,
  ]);

  const displayViewers = apiData?.data ?? [];
  const pagination = apiData?.pagination ?? null;

  return (
    <Dialog open={isOpen} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-5xl max-h-[85vh] overflow-hidden flex flex-col">
        <DialogHeader className="pb-2">
          <DialogTitle className="flex items-center gap-2">
            <Users className="w-5 h-5" />
            Viewers Details
          </DialogTitle>
        </DialogHeader>

        {/* Search and Filters */}
        <div className="space-y-3 md:px-6 pb-4 border-b">
          {/* Search Input */}
          <div className="relative">
            <Search className="absolute left-3 top-1/2 transform -translate-y-1/2 w-4 h-4 text-muted-foreground" />
            <Input
              ref={searchInputRef}
              placeholder="Search by username..."
              value={searchQuery}
              onChange={(e) => {
                setSearchQuery(e.target.value);
                setCurrentPage(1);
              }}
              className="pl-10 pr-10"
              disabled={isLoading}
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => {
                  setSearchQuery("");
                  setCurrentPage(1);
                }}
                className="absolute right-3 top-1/2 transform -translate-y-1/2"
              >
                <X className="w-4 h-4 text-muted-foreground hover:text-foreground" />
              </button>
            )}
          </div>

          {/* Filter Buttons */}
          <div className="flex flex-wrap gap-2">
            <span className="text-sm text-muted-foreground self-center">
              Filter:
            </span>
            {[
              { value: CompletionState.all, label: "All" },
              { value: CompletionState.completed, label: "Completed (90%+)" },
              { value: CompletionState.partial, label: "Partial (50-89%)" },
              { value: CompletionState.minimal, label: "Minimal (<50%)" },
            ].map(({ value, label }) => (
              <Badge
                key={value}
                variant={completion === value ? "default" : "outline"}
                className="cursor-pointer"
                onClick={() => {
                  setCompletion(value);
                  setCurrentPage(1);
                }}
              >
                {label}
              </Badge>
            ))}
          </div>
          <div className="flex md:hidden">
            <TableSortMenu
              options={SORT_OPTIONS}
              sortBy={sortBy}
              descending={sortOrder === "desc"}
              onSort={handleSort}
            />
          </div>
        </div>

        {/* Loading State */}
        {isLoading && (
          <div className="flex items-center justify-center py-8">
            <Loader2 className="w-5 h-5 animate-spin text-muted-foreground" />
            <span className="ml-2 text-sm text-muted-foreground">
              Loading...
            </span>
          </div>
        )}

        {/* Table */}
        {!isLoading && (
          <div className="overflow-auto flex-1 md:px-6">
            <div className="rounded-md border">
              <Table>
                <TableHeader className="max-md:hidden">
                  <TableRow>
                    <SortHeader
                      field="userName"
                      label="Username"
                      onSort={handleSort}
                    />
                    <SortHeader
                      field="watchCount"
                      label="Plays"
                      onSort={handleSort}
                    />
                    <SortHeader
                      field="totalWatchTime"
                      label="Time Watched"
                      onSort={handleSort}
                    />
                    <SortHeader
                      field="completionRate"
                      label="Completion"
                      onSort={handleSort}
                    />
                    <SortHeader
                      field="lastWatched"
                      label="Last Watched"
                      onSort={handleSort}
                    />
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {displayViewers.length === 0 ? (
                    <TableRow>
                      <TableCell colSpan={5} className="h-24 text-center">
                        {searchQuery || completion !== "all"
                          ? "No viewers match your search or filters"
                          : "No results."}
                      </TableCell>
                    </TableRow>
                  ) : (
                    displayViewers.map((viewer: ItemUserStats) => (
                      <ViewerRow key={viewer.user.id} viewer={viewer} />
                    ))
                  )}
                </TableBody>
              </Table>
            </div>
          </div>
        )}

        {/* Pagination Controls */}
        {!isLoading && pagination && (
          <div className="flex items-center justify-between space-x-2 py-4">
            <div>
              <p className="text-sm text-neutral-500">
                {pagination.total === 0
                  ? "0 - 0"
                  : `${(pagination.page - 1) * pagination.pageSize + 1} - ${
                      (pagination.page - 1) * pagination.pageSize +
                      displayViewers.length
                    }`}{" "}
                of {pagination.total} results.
              </p>
            </div>
            <div className="space-x-2">
              <Button
                variant="outline"
                size="sm"
                onClick={() => setCurrentPage(Math.max(1, currentPage - 1))}
                disabled={
                  currentPage <= 1 || isLoading || pagination.total === 0
                }
              >
                Previous
              </Button>
              <Button
                variant="outline"
                size="sm"
                onClick={() =>
                  setCurrentPage(
                    Math.min(pagination.totalPages, currentPage + 1),
                  )
                }
                disabled={
                  currentPage >= pagination.totalPages ||
                  isLoading ||
                  pagination.total === 0
                }
              >
                Next
              </Button>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

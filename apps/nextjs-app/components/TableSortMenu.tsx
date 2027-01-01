"use client";

import { ArrowDown, ArrowUp, ArrowUpDown } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

interface TableSortMenuProps<Id extends string> {
  options: { id: Id; label: string }[];
  sortBy?: string;
  descending?: boolean;
  onSort: (columnId: Id) => void;
}

/** Sorts a table on phones, where its column headers are hidden. */
export const TableSortMenu = <Id extends string>({
  options,
  sortBy,
  descending = false,
  onSort,
}: TableSortMenuProps<Id>) => (
  <DropdownMenu>
    <DropdownMenuTrigger asChild>
      <Button variant="outline" className="flex-1 md:hidden">
        Sort <ArrowUpDown className="ml-2 h-4 w-4" />
      </Button>
    </DropdownMenuTrigger>
    <DropdownMenuContent align="end">
      {options.map((option) => (
        <DropdownMenuItem
          key={option.id}
          className="justify-between"
          onSelect={() => onSort(option.id)}
        >
          {option.label}
          {sortBy === option.id && (descending ? <ArrowDown /> : <ArrowUp />)}
        </DropdownMenuItem>
      ))}
    </DropdownMenuContent>
  </DropdownMenu>
);

"use client";

import { Loader2 } from "lucide-react";
import { useState } from "react";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useQueryParams } from "@/hooks/useQueryParams";
import type { MediaTypeFilter } from "@/lib/db/people-stats";

interface Props {
  currentMediaType: MediaTypeFilter;
}

export function PeopleTypeTabs({ currentMediaType }: Props) {
  const { updateQueryParams, isLoading } = useQueryParams();

  // The page takes a while, so the tab that was pressed is marked at once
  const [pressed, setPressed] = useState<string>(currentMediaType);

  const handleValueChange = (value: string) => {
    setPressed(value);
    updateQueryParams({
      mediaType: value === "all" ? null : value,
    });
  };

  return (
    <Tabs
      value={isLoading ? pressed : currentMediaType}
      onValueChange={handleValueChange}
      className="mb-6 flex items-center gap-3"
    >
      <TabsList>
        <TabsTrigger value="all">All</TabsTrigger>
        <TabsTrigger value="Movie">Movies</TabsTrigger>
        <TabsTrigger value="Series">Series</TabsTrigger>
      </TabsList>
      {isLoading && (
        <Loader2
          aria-label="Loading"
          className="h-4 w-4 animate-spin text-muted-foreground"
        />
      )}
    </Tabs>
  );
}

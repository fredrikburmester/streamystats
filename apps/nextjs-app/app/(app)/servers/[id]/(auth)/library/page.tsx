import { redirect } from "next/navigation";
import { Suspense } from "react";
import { Container } from "@/components/Container";
import { PageTitle } from "@/components/PageTitle";
import { Skeleton } from "@/components/ui/skeleton";
import { getLibraries } from "@/lib/db/libraries";
import {
  getLibraryItemsWithStats,
  getPerLibraryStatistics,
} from "@/lib/db/library-statistics";
import { getServer } from "@/lib/db/server";
import { getViewerUserId, isUserAdmin } from "@/lib/db/users";
import { ItemWatchStatsTable } from "./ItemWatchStatsTable";
import { LibraryStatisticsCards } from "./LibraryStatisticsCards";

export default async function DashboardPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{
    page: string;
    search: string;
    sort_by: string;
    type: "Movie" | "Episode" | "Series";
    sort_order: string;
    libraries: string;
  }>;
}) {
  const { id } = await params;
  const {
    page,
    search,
    sort_by,
    sort_order,
    type,
    libraries: libraryIds,
  } = await searchParams;

  const server = await getServer({ serverId: id });

  if (!server) {
    redirect("/not-found");
  }

  const [isAdmin, viewerUserId] = await Promise.all([
    isUserAdmin(),
    getViewerUserId(),
  ]);
  const [libraries, perLibraryStats, items] = await Promise.all([
    getLibraries({ serverId: server.id, userId: viewerUserId }),
    getPerLibraryStatistics({ serverId: server.id, userId: viewerUserId }),
    getLibraryItemsWithStats({
      serverId: server.id,
      userId: viewerUserId,
      page,
      sortOrder: sort_order,
      sortBy: sort_by,
      type,
      search,
      libraryIds,
    }),
  ]);
  // The cards run in the browser, so what only admins see is left out here.
  const libraryStats = isAdmin
    ? perLibraryStats
    : perLibraryStats.map((stats) => ({
        ...stats,
        lastPlayedByUserId: null,
        lastPlayedByUserName: null,
      }));

  return (
    <Container>
      <PageTitle
        title="Library"
        subtitle="Search for any movie or episode on your server."
      />
      <LibraryStatisticsCards
        data={libraryStats}
        serverId={server.id}
        isAdmin={isAdmin}
      />
      <Suspense
        fallback={
          <div className="">
            <Skeleton className="w-full h-12 mb-4" />
            <Skeleton className="w-full h-64 mb-4" />
            <Skeleton className="w-full h-64" />
          </div>
        }
      >
        <ItemWatchStatsTable
          server={server}
          data={items}
          libraries={libraries}
        />
      </Suspense>
      {/* <UnwatchedTable server={server} data={unwatchedItems} /> */}
    </Container>
  );
}

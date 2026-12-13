import { redirect } from "next/navigation";
import { Suspense } from "react";
import { Container } from "@/components/Container";
import { PageTitle } from "@/components/PageTitle";
import { Skeleton } from "@/components/ui/skeleton";
import {
  getRecentlyAddedItems,
  getRecentlyAddedSeriesWithEpisodes,
} from "@/lib/db/recently-added";
import { getSeasonalRecommendations } from "@/lib/db/seasonal-recommendations";
import { getServer } from "@/lib/db/server";
import { getSimilarStatistics } from "@/lib/db/similar-statistics";
import { getMostWatchedItems } from "@/lib/db/statistics";
import { getMe, getViewerUserId, isUserAdmin } from "@/lib/db/users";
import type { ServerPublic } from "@/lib/types";
import { ActiveSessions } from "./ActiveSessions";
import { MostWatchedItems } from "./MostWatchedItems";
import { RecentlyAdded } from "./RecentlyAdded";
import { RecentlyAddedSeries } from "./RecentlyAddedSeries";
import { SeasonalRecommendations } from "./SeasonalRecommendations";
import { SimilarSeriesStatistics } from "./SimilarSeriesStatistics";
import { SimilarMovieStatistics } from "./SimilarStatistics";
import { UserLeaderboard } from "./UserLeaderboard";

export default async function DashboardPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;

  return (
    <Container className="relative flex flex-col">
      <Suspense fallback={<Skeleton className="h-48 w-full mb-8" />}>
        <DashboardContent serverId={id} />
      </Suspense>
    </Container>
  );
}

async function DashboardContent({ serverId }: { serverId: string }) {
  const server = await getServer({ serverId });

  if (!server) {
    redirect("/not-found");
  }

  const isAdmin = await isUserAdmin();

  return (
    <>
      {isAdmin && (
        <div className="mb-8">
          <ActiveSessions server={server} />
        </div>
      )}
      <PageTitle title="Home" />
      <GeneralStats server={server} />
    </>
  );
}

async function GeneralStats({ server }: { server: ServerPublic }) {
  const [me, isAdmin, viewerUserId] = await Promise.all([
    getMe(),
    isUserAdmin(),
    getViewerUserId(),
  ]);

  // Start both rows alongside the other stats, but stream each as it resolves.
  const recommendations = (type: "Movie" | "Series") =>
    getSimilarStatistics({
      serverId: server.id,
      type,
      viewerUserId: viewerUserId ?? null,
    });
  const movies = recommendations("Movie");
  const series = recommendations("Series");

  const [data, seasonalData, recentlyAddedMovies, recentlyAddedSeries] =
    await Promise.all([
      getMostWatchedItems({
        serverId: server.id,
        userId: isAdmin ? undefined : me?.id,
        viewerUserId,
      }),
      getSeasonalRecommendations({ serverId: server.id, viewerUserId }),
      getRecentlyAddedItems(server.id, "Movie", 20, 0, viewerUserId),
      getRecentlyAddedSeriesWithEpisodes(server.id, 7, 20, 0, viewerUserId),
    ]);

  return (
    <div className="flex flex-col gap-6">
      {/* <ServerSetupMonitor serverId={server.id} serverName={server.name} /> */}
      {seasonalData && (
        <SeasonalRecommendations data={seasonalData} server={server} />
      )}
      {recentlyAddedMovies.length > 0 && me && (
        <RecentlyAdded
          items={recentlyAddedMovies}
          server={server}
          itemType="Movie"
          userId={me.id}
        />
      )}
      {recentlyAddedSeries.length > 0 && me && (
        <RecentlyAddedSeries
          items={recentlyAddedSeries}
          server={server}
          userId={me.id}
        />
      )}
      <Suspense fallback={<Skeleton className="h-48 w-full" />}>
        <RecommendationRow
          results={movies}
          type="Movie"
          server={server}
          viewerUserId={viewerUserId ?? null}
        />
      </Suspense>
      <Suspense fallback={<Skeleton className="h-48 w-full" />}>
        <RecommendationRow
          results={series}
          type="Series"
          server={server}
          viewerUserId={viewerUserId ?? null}
        />
      </Suspense>
      <MostWatchedItems data={data} server={server} />
      {isAdmin ? <UserLeaderboard server={server} /> : null}
    </div>
  );
}

async function RecommendationRow({
  results,
  type,
  server,
  viewerUserId,
}: {
  results: ReturnType<typeof getSimilarStatistics>;
  type: "Movie" | "Series";
  server: ServerPublic;
  viewerUserId: string | null;
}) {
  const data = await results;
  if (!data.length) return null;
  const Row =
    type === "Movie" ? SimilarMovieStatistics : SimilarSeriesStatistics;
  return <Row data={data} server={server} viewerUserId={viewerUserId} />;
}

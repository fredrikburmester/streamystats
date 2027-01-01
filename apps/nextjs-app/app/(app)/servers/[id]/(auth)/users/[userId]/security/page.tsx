import { startOfISOWeek } from "date-fns";
import { redirect } from "next/navigation";
import { Container } from "@/components/Container";
import { LocationCredit } from "@/components/locations/LocationCredit";
import { PageTitle } from "@/components/PageTitle";
import { Badge } from "@/components/ui/badge";
import {
  getUserAnomalies,
  getUserFingerprint,
  getUserHourHistogram,
  getUserLocationHistory,
  getUserUniqueLocations,
} from "@/lib/db/locations";
import { getServer } from "@/lib/db/server";
import { getUserById } from "@/lib/db/users";
import { requirePageAdmin } from "@/lib/page-auth";
import { localToUtc, utcToLocal } from "@/lib/timezone";
import { UserSecurityContent } from "./UserSecurityContent";

export default async function UserSecurityPage({
  params,
}: {
  params: Promise<{ id: string; userId: string }>;
}) {
  const { id, userId } = await params;
  const server = await getServer({ serverId: id });

  if (!server) {
    redirect("/");
  }
  await requirePageAdmin(server.id);

  const user = await getUserById({ userId: userId, serverId: server.id });
  if (!user) {
    redirect("/");
  }

  const weekStart = localToUtc(
    startOfISOWeek(utcToLocal(new Date(), server.timezone)),
    server.timezone,
  );

  const [
    locations,
    locationHistory,
    fingerprint,
    anomalyData,
    weekHistogram,
    allTimeHistogram,
  ] = await Promise.all([
    getUserUniqueLocations(server.id, user.id),
    getUserLocationHistory(server.id, user.id, 20),
    getUserFingerprint(server.id, user.id),
    getUserAnomalies(server.id, user.id),
    getUserHourHistogram(server.id, user.id, weekStart),
    getUserHourHistogram(server.id, user.id),
  ]);

  return (
    <Container className="flex flex-col">
      <div className="flex flex-wrap items-center justify-between gap-2 mb-6">
        <PageTitle title={`${user.name} - Security`} />
        {anomalyData.unresolvedCount > 0 && (
          <Badge variant="destructive">
            {anomalyData.unresolvedCount} unresolved anomal
            {anomalyData.unresolvedCount === 1 ? "y" : "ies"}
          </Badge>
        )}
      </div>

      <UserSecurityContent
        serverId={server.id}
        userId={user.id}
        locations={locations}
        locationHistory={locationHistory}
        fingerprint={fingerprint}
        anomalies={anomalyData.anomalies}
        unresolvedCount={anomalyData.unresolvedCount}
        weekHistogram={weekHistogram}
        allTimeHistogram={allTimeHistogram}
      />
      <LocationCredit className="mt-6" />
    </Container>
  );
}

import { subDays } from "date-fns";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { Container } from "@/components/Container";
import { PageTitle } from "@/components/PageTitle";
import { Skeleton } from "@/components/ui/skeleton";
import { getServer } from "@/lib/db/server";
import {
  getTranscodingStatistics,
  getTranscodingStatisticsOverTime,
} from "@/lib/db/transcoding-statistics";

import { getMe, getUsers, isUserAdmin } from "@/lib/db/users";
import { formatLocalDate } from "@/lib/timezone";
import type { ServerPublic } from "@/lib/types";
import { TranscodingStatistics } from "../TranscodingStatistics";
import { TranscodingFilters } from "./TranscodingFilters";

export default async function TranscodingPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{
    startDate?: string;
    endDate?: string;
    userId?: string;
  }>;
}) {
  const { id } = await params;
  const { startDate, endDate, userId } = await searchParams;
  const server = await getServer({ serverId: id });

  if (!server) {
    redirect("/not-found");
  }

  // Default to 90d if no dates are provided
  if (!startDate && !endDate) {
    const today = new Date();
    const start = subDays(today, 90);
    const query = new URLSearchParams();
    query.set(
      "startDate",
      formatLocalDate(start, "yyyy-MM-dd", server.timezone),
    );
    query.set("endDate", formatLocalDate(today, "yyyy-MM-dd", server.timezone));
    if (userId) query.set("userId", userId);

    redirect(`/servers/${id}/dashboard/transcoding?${query.toString()}`);
  }

  const isAllTime = startDate === "all";
  const effectiveStartDate = isAllTime ? undefined : startDate;
  const effectiveEndDate = isAllTime ? undefined : endDate;

  const [isAdmin, me] = await Promise.all([isUserAdmin(), getMe()]);

  if (!me) {
    redirect("/not-found");
  }

  // Only admins can filter by user, everyone else sees their own sessions
  const users = isAdmin ? await getUsers({ serverId: server.id }) : [];
  const scopedUserId = isAdmin ? userId : me.id;

  return (
    <Container className="flex flex-col">
      <PageTitle title="Transcoding Statistics" />
      <TranscodingFilters
        users={users.map((u) => ({ id: u.id, name: u.name }))}
        showUserFilter={isAdmin}
      />
      <Suspense fallback={<Skeleton className="h-48 w-full" />}>
        <TranscodingStats
          server={server}
          startDate={effectiveStartDate}
          endDate={effectiveEndDate}
          userId={scopedUserId}
        />
      </Suspense>
    </Container>
  );
}

async function TranscodingStats({
  server,
  startDate,
  endDate,
  userId,
}: {
  server: ServerPublic;
  startDate?: string;
  endDate?: string;
  userId?: string;
}) {
  const [ts, history] = await Promise.all([
    getTranscodingStatistics(server.id, startDate, endDate, userId),
    getTranscodingStatisticsOverTime(server.id, startDate, endDate, userId),
  ]);

  return (
    <div className="flex flex-col gap-6">
      <TranscodingStatistics data={ts} history={history} />
    </div>
  );
}

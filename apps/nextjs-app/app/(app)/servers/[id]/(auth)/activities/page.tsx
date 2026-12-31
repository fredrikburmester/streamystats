import { parseISO } from "date-fns";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { Container } from "@/components/Container";
import { PageTitle } from "@/components/PageTitle";
import { Skeleton } from "@/components/ui/skeleton";
import { getActivities, getUniqueActivityTypes } from "@/lib/db/activities";
import { getServer } from "@/lib/db/server";
import { getUsers } from "@/lib/db/users";
import { requirePageAdmin } from "@/lib/page-auth";
import { ActivityLogTable } from "./ActivityLogTable";

export default async function ActivitiesPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{
    page?: string;
    sort_by?: string;
    sort_order?: string;
    search?: string;
    type?: string;
    startDate?: string;
    endDate?: string;
    userId?: string;
  }>;
}) {
  const { id } = await params;
  const {
    page,
    sort_by,
    sort_order,
    search,
    type,
    startDate,
    endDate,
    userId,
  } = await searchParams;

  const server = await getServer({ serverId: id });

  if (!server) {
    redirect("/setup");
  }
  await requirePageAdmin(server.id);

  const [users, activityTypes] = await Promise.all([
    getUsers({ serverId: server.id }),
    getUniqueActivityTypes(server.id),
  ]);

  const activities = await getActivities(server.id, {
    page: page ? Number.parseInt(page, 10) : 1,
    sortBy: sort_by || undefined,
    sortOrder: (sort_order as "asc" | "desc") || undefined,
    search: search || undefined,
    type: type || undefined,
    dateFrom: startDate ? parseISO(startDate) : undefined,
    dateTo: endDate ? parseISO(endDate) : undefined,
    userId: userId || undefined,
  });

  return (
    <Container className="flex flex-col">
      <PageTitle title="Activity Log" subtitle="All events on your server." />
      <Suspense
        fallback={
          <div className="flex flex-col gap-2 items-end">
            <Skeleton className="w-32 h-10" />
            <Skeleton className="w-full h-[calc(100svh-200px)] " />
          </div>
        }
      >
        <ActivityLogTable
          server={server}
          data={activities}
          users={users}
          activityTypes={activityTypes}
        />
      </Suspense>
    </Container>
  );
}

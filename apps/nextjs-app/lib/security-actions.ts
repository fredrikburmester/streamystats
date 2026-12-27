"use server";

import type { AnomalyFilterParams } from "@/lib/anomaly-filters";
import { requireActionAdmin } from "./action-auth";
import {
  resolveAllAnomalies,
  resolveAnomaliesByIds,
  resolveAnomaly,
  triggerGeolocationBackfill,
  unresolveAnomaly,
} from "./db/locations";

export async function resolveAnomalyAction(
  serverId: number,
  anomalyId: number,
  options: { resolutionNote?: string } = {},
): Promise<boolean> {
  const { serverId: id } = await requireActionAdmin(serverId);
  return await resolveAnomaly(id, anomalyId, {
    resolutionNote: options.resolutionNote,
  });
}

export async function unresolveAnomalyAction(
  serverId: number,
  anomalyId: number,
): Promise<boolean> {
  const { serverId: id } = await requireActionAdmin(serverId);
  return await unresolveAnomaly(id, anomalyId);
}

export async function resolveAnomaliesByIdsAction(
  serverId: number,
  anomalyIds: number[],
): Promise<number> {
  const { serverId: id } = await requireActionAdmin(serverId);
  return await resolveAnomaliesByIds(id, anomalyIds);
}

export async function resolveAllAnomaliesAction(
  serverId: number,
  filters: AnomalyFilterParams,
): Promise<number> {
  const { serverId: id } = await requireActionAdmin(serverId);
  return await resolveAllAnomalies(id, { filters });
}

export async function triggerGeolocationBackfillAction(
  serverId: number,
): ReturnType<typeof triggerGeolocationBackfill> {
  const { serverId: id } = await requireActionAdmin(serverId);
  return await triggerGeolocationBackfill(id);
}

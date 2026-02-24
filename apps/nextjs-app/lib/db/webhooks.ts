"use server";

import {
  db,
  type NewWebhook,
  type Webhook,
  type WebhookDelivery,
  webhookDeliveries,
  webhooks,
} from "@streamystats/database";
import { and, desc, eq } from "drizzle-orm";

export const getWebhooksForServer = async ({
  serverId,
}: {
  serverId: number;
}): Promise<Webhook[]> => {
  return await db
    .select()
    .from(webhooks)
    .where(eq(webhooks.serverId, serverId))
    .orderBy(desc(webhooks.createdAt));
};

export const createWebhook = async (data: NewWebhook): Promise<Webhook> => {
  const [webhook] = await db.insert(webhooks).values(data).returning();
  return webhook;
};

export const updateWebhook = async ({
  webhookId,
  serverId,
  data,
}: {
  webhookId: number;
  serverId: number;
  data: Partial<
    Pick<
      Webhook,
      | "name"
      | "url"
      | "headers"
      | "triggerType"
      | "triggerConditions"
      | "enabled"
    >
  >;
}): Promise<Webhook | null> => {
  const [updated] = await db
    .update(webhooks)
    .set({ ...data, updatedAt: new Date() })
    .where(and(eq(webhooks.id, webhookId), eq(webhooks.serverId, serverId)))
    .returning();
  return updated ?? null;
};

export const deleteWebhook = async ({
  webhookId,
  serverId,
}: {
  webhookId: number;
  serverId: number;
}): Promise<boolean> => {
  const result = await db
    .delete(webhooks)
    .where(and(eq(webhooks.id, webhookId), eq(webhooks.serverId, serverId)))
    .returning({ id: webhooks.id });
  return result.length > 0;
};

export const getWebhookDeliveries = async ({
  webhookId,
  limit = 20,
}: {
  webhookId: number;
  limit?: number;
}): Promise<WebhookDelivery[]> => {
  return await db
    .select()
    .from(webhookDeliveries)
    .where(eq(webhookDeliveries.webhookId, webhookId))
    .orderBy(desc(webhookDeliveries.createdAt))
    .limit(limit);
};

export function isValidWebhookUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

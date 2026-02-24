"use server";

import type { Webhook } from "@streamystats/database";
import { revalidatePath } from "next/cache";
import { isUserAdmin } from "@/lib/db/users";
import {
  createWebhook,
  deleteWebhook,
  getWebhookDeliveries,
  getWebhooksForServer,
  isValidWebhookUrl,
  updateWebhook,
} from "@/lib/db/webhooks";

interface ActionResult<T = undefined> {
  success: boolean;
  message: string;
  data?: T;
}

export async function getWebhooksAction(
  serverId: number,
): Promise<ActionResult<Webhook[]>> {
  const admin = await isUserAdmin();
  if (!admin) {
    return { success: false, message: "Unauthorized" };
  }

  try {
    const data = await getWebhooksForServer({ serverId });
    return { success: true, message: "OK", data };
  } catch (error) {
    return {
      success: false,
      message:
        error instanceof Error ? error.message : "Failed to fetch webhooks",
    };
  }
}

export async function createWebhookAction(
  serverId: number,
  data: {
    name: string;
    url: string;
    triggerType: string;
    triggerConditions?: Record<string, unknown>;
    headers?: Record<string, string>;
    enabled?: boolean;
  },
): Promise<ActionResult<Webhook>> {
  const admin = await isUserAdmin();
  if (!admin) {
    return { success: false, message: "Unauthorized" };
  }

  if (!data.name.trim()) {
    return { success: false, message: "Name is required" };
  }

  if (!isValidWebhookUrl(data.url)) {
    return { success: false, message: "Invalid URL. Must be http or https." };
  }

  try {
    const webhook = await createWebhook({
      serverId,
      name: data.name.trim(),
      url: data.url.trim(),
      triggerType: data.triggerType,
      triggerConditions: data.triggerConditions ?? {},
      headers: data.headers ?? {},
      enabled: data.enabled ?? true,
    });
    revalidatePath(`/servers/${serverId}/settings/webhooks`);
    return { success: true, message: "Webhook created", data: webhook };
  } catch (error) {
    return {
      success: false,
      message:
        error instanceof Error ? error.message : "Failed to create webhook",
    };
  }
}

export async function updateWebhookAction(
  serverId: number,
  webhookId: number,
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
  >,
): Promise<ActionResult<Webhook>> {
  const admin = await isUserAdmin();
  if (!admin) {
    return { success: false, message: "Unauthorized" };
  }

  if (data.url !== undefined && !isValidWebhookUrl(data.url)) {
    return { success: false, message: "Invalid URL. Must be http or https." };
  }

  if (data.name !== undefined && !data.name.trim()) {
    return { success: false, message: "Name is required" };
  }

  try {
    const webhook = await updateWebhook({ webhookId, serverId, data });
    if (!webhook) {
      return { success: false, message: "Webhook not found" };
    }
    revalidatePath(`/servers/${serverId}/settings/webhooks`);
    return { success: true, message: "Webhook updated", data: webhook };
  } catch (error) {
    return {
      success: false,
      message:
        error instanceof Error ? error.message : "Failed to update webhook",
    };
  }
}

export async function deleteWebhookAction(
  serverId: number,
  webhookId: number,
): Promise<ActionResult> {
  const admin = await isUserAdmin();
  if (!admin) {
    return { success: false, message: "Unauthorized" };
  }

  try {
    const deleted = await deleteWebhook({ webhookId, serverId });
    if (!deleted) {
      return { success: false, message: "Webhook not found" };
    }
    revalidatePath(`/servers/${serverId}/settings/webhooks`);
    return { success: true, message: "Webhook deleted" };
  } catch (error) {
    return {
      success: false,
      message:
        error instanceof Error ? error.message : "Failed to delete webhook",
    };
  }
}

export async function getWebhookDeliveriesAction(
  serverId: number,
  webhookId: number,
): Promise<ActionResult<Awaited<ReturnType<typeof getWebhookDeliveries>>>> {
  const admin = await isUserAdmin();
  if (!admin) {
    return { success: false, message: "Unauthorized" };
  }

  try {
    const data = await getWebhookDeliveries({ webhookId });
    return { success: true, message: "OK", data };
  } catch (error) {
    return {
      success: false,
      message:
        error instanceof Error ? error.message : "Failed to fetch deliveries",
    };
  }
}

export async function testWebhookAction(
  serverId: number,
  webhookId: number,
): Promise<ActionResult<{ statusCode: number }>> {
  const admin = await isUserAdmin();
  if (!admin) {
    return { success: false, message: "Unauthorized" };
  }

  try {
    const webhooks = await getWebhooksForServer({ serverId });
    const webhook = webhooks.find((w) => w.id === webhookId);
    if (!webhook) {
      return { success: false, message: "Webhook not found" };
    }

    const testPayload = {
      event: "test",
      webhookId: webhook.id,
      serverId,
      timestamp: new Date().toISOString(),
      message: "This is a test delivery from Streamystats.",
    };

    const response = await fetch(webhook.url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(webhook.headers as Record<string, string>),
      },
      body: JSON.stringify(testPayload),
      signal: AbortSignal.timeout(10_000),
    });

    if (!response.ok) {
      return {
        success: false,
        message: `Webhook responded with status ${response.status}`,
        data: { statusCode: response.status },
      };
    }

    return {
      success: true,
      message: `Test successful (${response.status})`,
      data: { statusCode: response.status },
    };
  } catch (error) {
    return {
      success: false,
      message: error instanceof Error ? error.message : "Test delivery failed",
    };
  }
}

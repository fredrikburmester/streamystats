import type { Job } from "pg-boss";
import { db, webhookDeliveries } from "@streamystats/database";
import { structuredLog as log } from "../utils/structured-log";
import { formatError } from "../utils/format-error";

export const WEBHOOK_DELIVERY_JOB_NAME = "webhook-deliver";

export interface WebhookDeliveryJobData {
  webhookId: number;
  serverId: number;
  sessionKey: string;
  triggerType: string;
  url: string;
  headers: Record<string, string>;
  payload: Record<string, unknown>;
}

export async function webhookDeliveryWorker(
  job: Job<WebhookDeliveryJobData>
): Promise<void> {
  const data = job.data;

  let statusCode: number | null = null;
  let success = false;
  let error: string | null = null;

  try {
    const response = await fetch(data.url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...data.headers,
      },
      body: JSON.stringify(data.payload),
      signal: AbortSignal.timeout(10_000),
    });

    statusCode = response.status;
    success = response.ok;

    if (!response.ok) {
      const body = await response.text().catch(() => "");
      error = body.slice(0, 1024);
    }

    log("webhook", {
      action: "delivered",
      webhookId: data.webhookId,
      serverId: data.serverId,
      triggerType: data.triggerType,
      statusCode,
      success,
    });
  } catch (err) {
    error = formatError(err).slice(0, 1024);
    log("webhook", {
      action: "delivery-error",
      webhookId: data.webhookId,
      serverId: data.serverId,
      triggerType: data.triggerType,
      error,
    });
  }

  try {
    await db.insert(webhookDeliveries).values({
      webhookId: data.webhookId,
      serverId: data.serverId,
      triggerType: data.triggerType,
      sessionKey: data.sessionKey,
      payload: data.payload,
      statusCode,
      success,
      error,
    });
  } catch (err) {
    log("webhook", {
      action: "log-error",
      webhookId: data.webhookId,
      error: formatError(err),
    });
  }
}

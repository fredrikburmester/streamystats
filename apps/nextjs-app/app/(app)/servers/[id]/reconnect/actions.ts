"use server";

import { cookies } from "next/headers";
import { z } from "zod/v4";
import {
  getServerWithSecrets,
  type UpdateServerConnectionResult,
  updateServerConnection,
} from "@/lib/db/server";
import { canUpdateConnection } from "@/lib/reconnect-access";
import { shouldUseSecureCookies } from "@/lib/secure-cookies";
import { getSession } from "@/lib/session";

const updateConnectionSchema = z.object({
  serverId: z.number().int().positive(),
  url: z.string().min(1).max(1000),
  internalUrl: z.string().max(1000).nullish(),
  apiKey: z.string().min(1).max(500),
  username: z.string().min(1).max(200),
  password: z.string().max(500).nullish(),
  name: z.string().max(200).optional(),
});

export const updateServerConnectionAction = async (input: {
  serverId: number;
  url: string;
  internalUrl?: string | null;
  apiKey: string;
  username: string;
  password?: string | null;
  userAgent?: string;
}): Promise<UpdateServerConnectionResult> => {
  try {
    const parsed = updateConnectionSchema.safeParse(input);
    if (!parsed.success) {
      return { success: false, message: "Invalid input" };
    }

    const { serverId, url, internalUrl, apiKey, username, password } =
      parsed.data;

    const [session, server] = await Promise.all([
      getSession(),
      getServerWithSecrets({ serverId }),
    ]);
    if (
      !canUpdateConnection({
        session,
        serverId,
        storedApiKey: server?.apiKey,
        submittedApiKey: apiKey,
      })
    ) {
      return {
        success: false,
        message:
          "Sign in as an administrator first, or use the API key Streamystats already has for this server.",
      };
    }

    const result = await updateServerConnection({
      serverId,
      url,
      internalUrl,
      apiKey,
      username,
      password,
      userAgent: input.userAgent,
    });

    if (result.success && result.accessToken && result.userId) {
      const secure = await shouldUseSecureCookies();
      const maxAge = 30 * 24 * 60 * 60;

      const c = await cookies();

      c.set("streamystats-token", result.accessToken, {
        httpOnly: true,
        sameSite: "lax",
        path: "/",
        maxAge,
        secure,
      });

      c.set(
        "streamystats-user",
        JSON.stringify({
          name: result.username ?? username,
          id: result.userId,
          serverId,
        }),
        {
          httpOnly: true,
          sameSite: "lax",
          path: "/",
          maxAge,
          secure,
        },
      );
    }

    return result;
  } catch (error) {
    return {
      success: false,
      message:
        error instanceof Error
          ? error.message
          : "Failed to update server connection",
    };
  }
};

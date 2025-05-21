"use server";

import { getToken } from "../token";

export type Actor = {
  name: string;
  role: string;
  count: number;
  items: string[];
  jellyfin_id: string;
  image_tag?: string;
};

export const getFavoriteActors = async (
  serverId: number | string
): Promise<Actor[]> => {
  try {
    const res = await fetch(
      `${process.env.API_URL}/servers/${serverId}/statistics/favorite-actors`,
      {
        cache: "no-store",
        headers: {
          Authorization: `Bearer ${await getToken()}`,
          "Content-Type": "application/json",
        },
        next: {
          revalidate: 60 * 60,
        },
      }
    );

    if (!res.ok) {
      console.error(
        `Error fetching favorite actors: ${res.status} ${res.statusText}`
      );
      return [];
    }

    const data = await res.json();
    return data.data || [];
  } catch (error) {
    console.error("Error fetching favorite actors:", error);
    return [];
  }
};

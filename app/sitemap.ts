import type { MetadataRoute } from "next";
import { publicSupabase } from "@/lib/supabase/public";

const BASE_URL = "https://forgevyn.com";

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const lastModified = new Date();

  const staticRoutes: MetadataRoute.Sitemap = [
    { url: BASE_URL, lastModified, changeFrequency: "daily", priority: 1 },
    {
      url: `${BASE_URL}/search`,
      lastModified,
      changeFrequency: "weekly",
      priority: 0.8,
    },
    {
      url: `${BASE_URL}/templates`,
      lastModified,
      changeFrequency: "monthly",
      priority: 0.7,
    },
    {
      url: `${BASE_URL}/developer/register`,
      lastModified,
      changeFrequency: "monthly",
      priority: 0.6,
    },
    { url: `${BASE_URL}/support`, lastModified, changeFrequency: "monthly", priority: 0.5 },
    { url: `${BASE_URL}/terms`, lastModified, changeFrequency: "yearly", priority: 0.3 },
    { url: `${BASE_URL}/privacy`, lastModified, changeFrequency: "yearly", priority: 0.3 },
    {
      url: `${BASE_URL}/content-policy`,
      lastModified,
      changeFrequency: "yearly",
      priority: 0.3,
    },
  ];

  try {
    const [games, profiles] = await Promise.all([
      publicSupabase
        .from("games")
        .select("id, updated_at")
        .eq("status", "published")
        .eq("is_published", true)
        .eq("is_banned", false)
        .order("updated_at", { ascending: false })
        .limit(1000),
      publicSupabase
        .from("profiles")
        .select("username, created_at")
        .order("created_at", { ascending: false })
        .limit(1000),
    ]);

    const gameRoutes: MetadataRoute.Sitemap = (games.data ?? []).map((game) => ({
      url: `${BASE_URL}/g/${game.id}`,
      lastModified: game.updated_at ? new Date(game.updated_at) : lastModified,
      changeFrequency: "weekly",
      priority: 0.9,
    }));

    const profileRoutes: MetadataRoute.Sitemap = (profiles.data ?? []).map(
      (profile) => ({
        url: `${BASE_URL}/profile/${profile.username}`,
        lastModified: profile.created_at
          ? new Date(profile.created_at)
          : lastModified,
        changeFrequency: "weekly",
        priority: 0.6,
      }),
    );

    return [...staticRoutes, ...gameRoutes, ...profileRoutes];
  } catch {
    return staticRoutes;
  }
}

import { cache } from "react";
import { publicSupabase } from "@/lib/supabase/public";

export type PublicGame = {
  id: string;
  title: string;
  description: string;
  thumbnail_url: string | null;
};

export const getPublicGame = cache(
  async (id: string): Promise<PublicGame | null> => {
    const { data } = await publicSupabase
      .from("games")
      .select("id, title, description, thumbnail_url")
      .eq("id", id)
      .eq("status", "published")
      .eq("is_published", true)
      .eq("is_banned", false)
      .maybeSingle();

    return (data as PublicGame | null) ?? null;
  },
);

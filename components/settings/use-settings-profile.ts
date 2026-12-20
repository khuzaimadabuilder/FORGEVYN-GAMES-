"use client";

import { useCallback, useEffect, useState } from "react";
import { useAuth } from "@/components/auth-modal";
import { getProfileById, type ProfileRow } from "@/lib/social/client";

/** Loads the signed-in user's profile row for the settings sub-pages. */
export function useSettingsProfile() {
  const { user } = useAuth();
  const [profile, setProfile] = useState<ProfileRow | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!user) return;
    setProfile(await getProfileById(user.id));
  }, [user]);

  useEffect(() => {
    queueMicrotask(() => {
      void load();
    });
  }, [load]);

  return { user, profile, setProfile, error, setError };
}

"use client";

import { useState } from "react";
import { Lock, Unlock } from "lucide-react";
import { useToast } from "@/components/toast";
import { SettingsShell } from "@/components/settings/settings-shell";
import { ToggleCard } from "@/components/settings/toggle-card";
import { useSettingsProfile } from "@/components/settings/use-settings-profile";
import { setAccountPrivacy } from "@/lib/social/client";

export default function PrivacySettingsPage() {
  const { user, profile, setProfile, error, setError } = useSettingsProfile();
  const { showToast } = useToast();
  const [busy, setBusy] = useState(false);

  const isPrivate = profile?.is_private ?? false;

  async function togglePrivacy() {
    if (!profile || !user || busy) return;

    const next = !isPrivate;
    setBusy(true);
    setError(null);
    setProfile({ ...profile, is_private: next });

    const updateError = await setAccountPrivacy(user.id, next);
    setBusy(false);

    if (updateError) {
      setProfile({ ...profile, is_private: !next });
      setError(updateError);
      return;
    }

    showToast(
      next ? "Your account is now private." : "Your account is now public.",
      "success",
    );
  }

  return (
    <SettingsShell
      title="Privacy"
      subtitle="Choose who can click and message you."
    >
      {error && (
        <p className="mt-4 rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-300">
          {error}
        </p>
      )}

      <ToggleCard
        icon={
          isPrivate ? (
            <Lock className="h-4 w-4 text-accent" />
          ) : (
            <Unlock className="h-4 w-4 text-slate-400" />
          )
        }
        title={isPrivate ? "Private account" : "Public account"}
        description={
          isPrivate
            ? "Only people you clicked can click you back. Your profile stays visible."
            : "Anyone can click you and see your profile."
        }
        checked={isPrivate}
        disabled={!profile || busy}
        onToggle={() => void togglePrivacy()}
        leftLabel="Public"
        rightLabel="Private"
        ariaLabel="Private account"
      />
    </SettingsShell>
  );
}

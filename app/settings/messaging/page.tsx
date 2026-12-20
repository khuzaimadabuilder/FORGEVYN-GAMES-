"use client";

import { useState } from "react";
import { Eye, EyeOff, MessageCircle } from "lucide-react";
import { useToast } from "@/components/toast";
import { SettingsShell } from "@/components/settings/settings-shell";
import { ToggleCard } from "@/components/settings/toggle-card";
import { useSettingsProfile } from "@/components/settings/use-settings-profile";
import { setMessageRequests, setReadReceipts } from "@/lib/social/client";

export default function MessagingSettingsPage() {
  const { user, profile, setProfile, error, setError } = useSettingsProfile();
  const { showToast } = useToast();
  const [messageBusy, setMessageBusy] = useState(false);
  const [receiptsBusy, setReceiptsBusy] = useState(false);

  async function toggleMessageRequests() {
    if (!profile || !user || messageBusy) return;

    const next = !profile.message_requests_enabled;
    setMessageBusy(true);
    setError(null);
    setProfile({ ...profile, message_requests_enabled: next });

    const updateError = await setMessageRequests(user.id, next);
    setMessageBusy(false);

    if (updateError) {
      setProfile({ ...profile, message_requests_enabled: !next });
      setError(updateError);
      return;
    }

    showToast(
      next ? "Message requests are on." : "Message requests are off.",
      "success",
    );
  }

  async function toggleReadReceipts() {
    if (!profile || !user || receiptsBusy) return;

    const next = !profile.read_receipts_enabled;
    setReceiptsBusy(true);
    setError(null);
    setProfile({ ...profile, read_receipts_enabled: next });

    const updateError = await setReadReceipts(user.id, next);
    setReceiptsBusy(false);

    if (updateError) {
      setProfile({ ...profile, read_receipts_enabled: !next });
      setError(updateError);
      return;
    }

    showToast(next ? "Read receipts are on." : "Read receipts are off.", "success");
  }

  return (
    <SettingsShell
      title="Messaging"
      subtitle="Control message requests and read receipts."
    >
      {error && (
        <p className="mt-4 rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-300">
          {error}
        </p>
      )}

      <ToggleCard
        icon={<MessageCircle className="h-4 w-4 text-accent" />}
        title="Message requests"
        description="When on, people you haven't clicked must send a request before they can message you. Private accounts always ask for a request from people you haven't clicked."
        checked={profile?.message_requests_enabled ?? false}
        disabled={!profile || messageBusy}
        onToggle={() => void toggleMessageRequests()}
        ariaLabel="Message requests"
      />

      <ToggleCard
        icon={
          profile?.read_receipts_enabled !== false ? (
            <Eye className="h-4 w-4 text-accent" />
          ) : (
            <EyeOff className="h-4 w-4 text-slate-400" />
          )
        }
        title="Read receipts"
        description="When off, you won't see when others read your messages, and they won't see when you read theirs."
        checked={profile?.read_receipts_enabled !== false}
        disabled={!profile || receiptsBusy}
        onToggle={() => void toggleReadReceipts()}
        ariaLabel="Read receipts"
      />
    </SettingsShell>
  );
}

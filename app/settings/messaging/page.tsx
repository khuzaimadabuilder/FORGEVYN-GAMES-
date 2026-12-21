"use client";

import { useEffect, useState } from "react";
import { Bell, BellOff, Eye, EyeOff, Mail, MessageCircle } from "lucide-react";
import { useToast } from "@/components/toast";
import { SettingsShell } from "@/components/settings/settings-shell";
import { ToggleCard } from "@/components/settings/toggle-card";
import { useSettingsProfile } from "@/components/settings/use-settings-profile";
import {
  setEmailPreferences,
  setMessageRequests,
  setPushMessageNotifications,
  setReadReceipts,
} from "@/lib/social/client";
import {
  disablePush,
  enablePush,
  getPushStatus,
  pushSupported,
  showLocalNotification,
  type PushStatus,
} from "@/lib/push/client";

export default function MessagingSettingsPage() {
  const { user, profile, setProfile, error, setError } = useSettingsProfile();
  const { showToast } = useToast();
  const [messageBusy, setMessageBusy] = useState(false);
  const [receiptsBusy, setReceiptsBusy] = useState(false);
  const [emailBusy, setEmailBusy] = useState<string | null>(null);
  const [pushStatus, setPushStatus] = useState<PushStatus>("default");
  const [pushBusy, setPushBusy] = useState(false);
  const [messagePushBusy, setMessagePushBusy] = useState(false);

  useEffect(() => {
    queueMicrotask(async () => {
      setPushStatus(await getPushStatus());
    });
  }, []);

  async function togglePush() {
    if (!user || pushBusy) return;

    setPushBusy(true);
    const subscribed = pushStatus === "subscribed";
    const result = subscribed
      ? await disablePush(user.id)
      : await enablePush(user.id);

    setPushStatus(await getPushStatus());
    setPushBusy(false);

    if (result) {
      showToast(result, "error");
      return;
    }

    showToast(
      subscribed ? "Notifications are off." : "Notifications are on.",
      "success",
    );
  }

  async function toggleMessagePush() {
    if (!profile || !user || messagePushBusy) return;

    const next = !profile.push_message_notifications;
    setMessagePushBusy(true);
    setError(null);
    setProfile({ ...profile, push_message_notifications: next });

    const updateError = await setPushMessageNotifications(user.id, next);
    setMessagePushBusy(false);

    if (updateError) {
      setProfile({ ...profile, push_message_notifications: !next });
      setError(updateError);
      return;
    }

    showToast(
      next ? "Message notifications are on." : "Message notifications are off.",
      "success",
    );
  }

  async function testNotification() {
    const result = await showLocalNotification();
    if (result) showToast(result, "error");
    else showToast("Test notification sent.", "success");
  }

  async function toggleEmail(kind: "moderation" | "bans") {
    if (!profile || !user || emailBusy) return;

    const current =
      kind === "bans"
        ? profile.email_ban_notices
        : profile.email_moderation_notices;
    const next = !current;
    const optimistic =
      kind === "bans"
        ? { email_ban_notices: next }
        : { email_moderation_notices: next };

    setEmailBusy(kind);
    setError(null);
    setProfile({ ...profile, ...optimistic });

    const updateError = await setEmailPreferences(
      user.id,
      kind === "bans" ? { bans: next } : { moderation: next },
    );
    setEmailBusy(null);

    if (updateError) {
      setProfile(
        kind === "bans"
          ? { ...profile, email_ban_notices: current }
          : { ...profile, email_moderation_notices: current },
      );
      setError(updateError);
      return;
    }

    showToast(
      kind === "bans"
        ? next
          ? "Ban emails are on."
          : "Ban emails are off."
        : next
          ? "Moderation emails are on."
          : "Moderation emails are off.",
      "success",
    );
  }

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

      <h2 className="mt-6 text-xs font-semibold uppercase tracking-[0.14em] text-slate-500">
        Notifications
      </h2>

      <section className="mt-4 rounded-2xl border border-white/[0.08] bg-white/[0.03] p-5">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 className="flex items-center gap-2 text-sm font-semibold text-white">
              {pushStatus === "subscribed" ? (
                <Bell className="h-4 w-4 text-accent" />
              ) : (
                <BellOff className="h-4 w-4 text-slate-400" />
              )}
              Push notifications
            </h2>
            <p className="mt-1 max-w-md text-xs leading-5 text-slate-500">
              Get notified on this device for message requests, accepted chats,
              likes and moderation updates.
            </p>
          </div>

          <button
            type="button"
            role="switch"
            aria-checked={pushStatus === "subscribed"}
            aria-label="Push notifications"
            onClick={() => void togglePush()}
            disabled={!pushSupported() || pushBusy || pushStatus === "unsupported" || pushStatus === "denied"}
            className={`relative h-7 w-12 shrink-0 rounded-full transition-colors disabled:opacity-50 ${
              pushStatus === "subscribed" ? "bg-accent" : "bg-white/15"
            }`}
          >
            <span
              className={`absolute top-1 h-5 w-5 rounded-full bg-white transition-all ${
                pushStatus === "subscribed" ? "left-6" : "left-1"
              }`}
            />
          </button>
        </div>

        {pushStatus === "unsupported" && (
          <p className="mt-3 text-xs text-slate-500">
            This browser doesn&apos;t support push notifications.
          </p>
        )}
        {pushStatus === "denied" && (
          <p className="mt-3 text-xs text-amber-300">
            Notifications are blocked for ForgeVyn. Allow them in your browser
            settings, then try again.
          </p>
        )}

        {pushStatus === "subscribed" && (
          <button
            type="button"
            onClick={() => void testNotification()}
            className="mt-3 inline-flex h-9 items-center gap-2 rounded-lg border border-white/10 bg-white/5 px-3 text-xs font-medium text-slate-200 transition-colors hover:text-accent"
          >
            <Bell className="h-3.5 w-3.5" />
            Send test notification
          </button>
        )}
      </section>

      <ToggleCard
        icon={<MessageCircle className="h-4 w-4 text-accent" />}
        title="New message notifications"
        description="Push alerts for new direct messages. Message requests, accepted chats, likes and moderation notices are sent separately."
        checked={profile?.push_message_notifications !== false}
        disabled={!profile || messagePushBusy}
        onToggle={() => void toggleMessagePush()}
        ariaLabel="New message notifications"
      />

      <h2 className="mt-6 text-xs font-semibold uppercase tracking-[0.14em] text-slate-500">
        Email notifications
      </h2>

      <ToggleCard
        icon={<Mail className="h-4 w-4 text-accent" />}
        title="Moderation emails"
        description="Warnings and moderation updates about your games, sent to your account email."
        checked={profile?.email_moderation_notices !== false}
        disabled={!profile || emailBusy !== null}
        onToggle={() => void toggleEmail("moderation")}
        ariaLabel="Moderation emails"
      />

      <ToggleCard
        icon={<Mail className="h-4 w-4 text-accent" />}
        title="Ban emails"
        description="Emails when your account or one of your games is banned."
        checked={profile?.email_ban_notices !== false}
        disabled={!profile || emailBusy !== null}
        onToggle={() => void toggleEmail("bans")}
        ariaLabel="Ban emails"
      />
    </SettingsShell>
  );
}

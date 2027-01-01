"use client";

import { supabase } from "@/lib/supabase/client";
import { VAPID_PUBLIC_KEY } from "./config";

/**
 * Browser-side web push helpers.
 *
 * The subscription keys are written straight to push_subscriptions
 * (owner-only RLS). The VAPID private key never leaves the server.
 */

export type PushStatus =
  | "unsupported"
  | "denied"
  | "default"
  | "subscribed"
  | "unsubscribed";

export function pushSupported(): boolean {
  return (
    typeof window !== "undefined" &&
    "serviceWorker" in navigator &&
    "PushManager" in window &&
    "Notification" in window
  );
}

function urlBase64ToUint8Array(value: string): Uint8Array {
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, "=");
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

export async function registerServiceWorker(): Promise<ServiceWorkerRegistration | null> {
  if (!pushSupported()) return null;

  try {
    return await navigator.serviceWorker.register("/sw.js", {
      updateViaCache: "none",
    });
  } catch {
    return null;
  }
}

export async function getPushStatus(): Promise<PushStatus> {
  if (!pushSupported()) return "unsupported";
  if (Notification.permission === "denied") return "denied";
  if (Notification.permission === "default") return "default";

  try {
    const registration = await navigator.serviceWorker.getRegistration();
    if (!registration) return "unsubscribed";
    const subscription = await registration.pushManager.getSubscription();
    return subscription ? "subscribed" : "unsubscribed";
  } catch {
    return "unsubscribed";
  }
}

export async function enablePush(userId: string): Promise<string | null> {
  if (!pushSupported()) {
    return "This browser doesn't support notifications.";
  }

  const permission = await Notification.requestPermission();
  if (permission !== "granted") {
    return "Notifications were not allowed. You can enable them in your browser settings.";
  }

  const registration = await registerServiceWorker();
  if (!registration) return "Could not start the notification service worker.";

  try {
    const existing = await registration.pushManager.getSubscription();
    const subscription =
      existing ??
      (await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(VAPID_PUBLIC_KEY) as unknown as BufferSource,
      }));

    const json = subscription.toJSON();
    const endpoint = json.endpoint ?? subscription.endpoint;
    const p256dh = json.keys?.p256dh;
    const auth = json.keys?.auth;

    if (!endpoint || !p256dh || !auth) {
      return "Could not read the notification subscription.";
    }

    const { error } = await supabase.from("push_subscriptions").upsert(
      {
        user_id: userId,
        endpoint,
        p256dh,
        auth,
        created_at: new Date().toISOString(),
      },
      { onConflict: "user_id,endpoint" },
    );

    if (error) return error.message;
    return null;
  } catch {
    return "Could not enable notifications on this device.";
  }
}

export async function disablePush(userId: string): Promise<string | null> {
  try {
    const registration = await navigator.serviceWorker.getRegistration();
    const subscription = await registration?.pushManager.getSubscription();

    if (subscription) {
      await supabase
        .from("push_subscriptions")
        .delete()
        .eq("user_id", userId)
        .eq("endpoint", subscription.endpoint);
      await subscription.unsubscribe();
    } else {
      await supabase.from("push_subscriptions").delete().eq("user_id", userId);
    }

    return null;
  } catch {
    return "Could not turn notifications off. Try again.";
  }
}

/** Immediate local notification so users can confirm it works. */
export async function showLocalNotification(): Promise<string | null> {
  if (!pushSupported()) return "This browser doesn't support notifications.";
  if (Notification.permission !== "granted") {
    return "Allow notifications first.";
  }

  const registration = await registerServiceWorker();
  if (!registration) return "The notification service worker isn't ready.";

  try {
    await registration.showNotification("ForgeVyn", {
      body: "Notifications are working on this device.",
      icon: "/brand/forgevyn-icon-192.png",
      badge: "/brand/forgevyn-icon-192.png",
      data: { url: "/settings/messaging" },
    });
    return null;
  } catch {
    return "Could not show a notification. Check your browser settings.";
  }
}

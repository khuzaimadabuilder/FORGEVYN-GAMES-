import { VAPID_PUBLIC_KEY, VAPID_SUBJECT } from "./config";
import { encryptPushPayload } from "./encrypt";
import { createVapidAuthHeader } from "./vapid";

/**
 * Server-side Web Push sender.
 *
 * Runs in the Cloudflare Worker using Web Crypto only (VAPID JWT + RFC 8291
 * payload encryption). VAPID_PRIVATE_KEY is read from the server environment;
 * it is never sent to the browser.
 */

export type PushSubscriptionRow = {
  endpoint: string;
  p256dh: string;
  auth: string;
};

export type PushMessage = {
  title: string;
  body: string;
  url?: string;
  tag?: string;
  source?: "forgevyn";
};

export type PushSendResult = "sent" | "expired" | "failed" | "unconfigured";

export function pushConfigured(): boolean {
  return Boolean(process.env.VAPID_PRIVATE_KEY && VAPID_PUBLIC_KEY);
}

export async function sendWebPush(
  subscription: PushSubscriptionRow,
  message: PushMessage,
): Promise<PushSendResult> {
  const privateKey = process.env.VAPID_PRIVATE_KEY;
  if (!privateKey || !VAPID_PUBLIC_KEY) return "unconfigured";

  try {
    const payload = new TextEncoder().encode(
      JSON.stringify({ source: "forgevyn", ...message }),
    );
    const body = await encryptPushPayload(
      payload,
      subscription.p256dh,
      subscription.auth,
    );
    const authorization = await createVapidAuthHeader({
      endpoint: subscription.endpoint,
      publicKey: VAPID_PUBLIC_KEY,
      privateKey,
      subject: VAPID_SUBJECT,
    });

    const response = await fetch(subscription.endpoint, {
      method: "POST",
      headers: {
        TTL: "86400",
        Urgency: "normal",
        "Content-Encoding": "aes128gcm",
        Authorization: authorization,
      },
      body: body as unknown as BodyInit,
    });

    // 404/410 mean the subscription is gone and must be deleted.
    if (response.status === 404 || response.status === 410) return "expired";
    if (!response.ok) return "failed";
    return "sent";
  } catch {
    return "failed";
  }
}

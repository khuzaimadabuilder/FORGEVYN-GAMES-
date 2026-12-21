// Web Push configuration. The public key is safe to ship to the browser;
// the matching private key lives only in a Cloudflare secret.
export const VAPID_PUBLIC_KEY =
  process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY ??
  "BKtTvZS7qP8BXZhjHjQ47GYBl2HFL8gy1g2xcV-XbFZliZv3ABzs_LqgB4h_16AEUI8dZiMfZuzdRNUE-WeOLsQ";

export const VAPID_SUBJECT =
  process.env.VAPID_SUBJECT ?? "mailto:support@forgevyn.com";

/**
 * VAPID (RFC 8292) JWT signing with Web Crypto only.
 *
 * Runs in the Cloudflare Worker (no Node crypto / web-push dependency).
 * VAPID_PRIVATE_KEY is the base64url-encoded 32-byte P-256 scalar (a PEM
 * PKCS#8 block is also accepted); the public key is the uncompressed point.
 */

export function base64UrlToBytes(value: string): Uint8Array {
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, "=");
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

export function bytesToBase64Url(value: ArrayBuffer | Uint8Array): string {
  const bytes = value instanceof Uint8Array ? value : new Uint8Array(value);
  let binary = "";
  for (let index = 0; index < bytes.length; index += 1) {
    binary += String.fromCharCode(bytes[index]);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

async function importVapidPrivateKey(
  privateKey: string,
  publicKey: string,
): Promise<CryptoKey> {
  if (privateKey.includes("BEGIN")) {
    const der = base64UrlToBytes(
      privateKey
        .replace(/-----BEGIN [^-]+-----/g, "")
        .replace(/-----END [^-]+-----/g, "")
        .replace(/\s+/g, ""),
    );
    return crypto.subtle.importKey(
      "pkcs8",
      der as unknown as ArrayBuffer,
      { name: "ECDSA", namedCurve: "P-256" },
      false,
      ["sign"],
    );
  }

  const publicBytes = base64UrlToBytes(publicKey);
  if (publicBytes.length !== 65 || publicBytes[0] !== 0x04) {
    throw new Error("The VAPID public key is not a valid P-256 point.");
  }

  const jwk: JsonWebKey = {
    kty: "EC",
    crv: "P-256",
    d: privateKey,
    x: bytesToBase64Url(publicBytes.slice(1, 33)),
    y: bytesToBase64Url(publicBytes.slice(33, 65)),
    ext: true,
  };

  return crypto.subtle.importKey(
    "jwk",
    jwk,
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign"],
  );
}

/** Build the signed `Authorization: vapid t=…, k=…` header value. */
export async function createVapidAuthHeader(options: {
  endpoint: string;
  publicKey: string;
  privateKey: string;
  subject: string;
}): Promise<string> {
  const audience = new URL(options.endpoint).origin;
  const header = { typ: "JWT", alg: "ES256" };
  const payload = {
    aud: audience,
    exp: Math.floor(Date.now() / 1000) + 12 * 60 * 60,
    sub: options.subject,
  };

  const encodedHeader = bytesToBase64Url(
    new TextEncoder().encode(JSON.stringify(header)),
  );
  const encodedPayload = bytesToBase64Url(
    new TextEncoder().encode(JSON.stringify(payload)),
  );
  const unsigned = `${encodedHeader}.${encodedPayload}`;

  const key = await importVapidPrivateKey(options.privateKey, options.publicKey);
  const signature = await crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" },
    key,
    new TextEncoder().encode(unsigned),
  );

  return `vapid t=${unsigned}.${bytesToBase64Url(signature)}, k=${options.publicKey}`;
}

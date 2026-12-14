/**
 * End-to-end encryption helpers for ForgeVyn direct chat.
 *
 * Each user has an ECDH P-256 key pair. The public key is stored in Supabase so
 * other players can derive a shared AES key. The private key is exported as
 * PKCS#8, encrypted locally with AES-GCM using a PBKDF2 key from the user's
 * passphrase, and only the wrapped blob is stored server-side. A fresh browser
 * session restores the private key by asking for that passphrase.
 */

export type StoredChatKey = {
  public_key: string;
  private_wrapped: string;
  wrap_salt: string;
  wrap_iv: string;
};

export type EncryptedPayload = {
  ciphertext: string;
  iv: string;
};

const PBKDF2_ITERATIONS = 210_000;

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunkSize = 0x8000;

  for (let index = 0; index < bytes.length; index += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunkSize));
  }

  return btoa(binary);
}

function fromBase64(value: string): Uint8Array {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);

  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }

  return bytes;
}

/** Web Crypto wants an ArrayBuffer; typed-array generics can widen to SharedArrayBuffer. */
function bufferOf(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(
    bytes.byteOffset,
    bytes.byteOffset + bytes.byteLength,
  ) as ArrayBuffer;
}

export function validatePassphrase(passphrase: string): string | null {
  if (passphrase.length < 8) {
    return "Use a passphrase of at least 8 characters.";
  }

  if (passphrase.length > 200) {
    return "That passphrase is too long.";
  }

  return null;
}

async function deriveWrapKey(
  passphrase: string,
  salt: Uint8Array,
  usage: KeyUsage,
): Promise<CryptoKey> {
  const material = await crypto.subtle.importKey(
    "raw",
    bufferOf(new TextEncoder().encode(passphrase)),
    "PBKDF2",
    false,
    ["deriveKey"],
  );

  return crypto.subtle.deriveKey(
    {
      name: "PBKDF2",
      salt: bufferOf(salt),
      iterations: PBKDF2_ITERATIONS,
      hash: "SHA-256",
    },
    material,
    { name: "AES-GCM", length: 256 },
    false,
    [usage],
  );
}

export async function createIdentity(passphrase: string): Promise<StoredChatKey> {
  const error = validatePassphrase(passphrase);
  if (error) throw new Error(error);

  const keyPair = await crypto.subtle.generateKey(
    { name: "ECDH", namedCurve: "P-256" },
    true,
    ["deriveBits"],
  );

  const publicRaw = await crypto.subtle.exportKey("spki", keyPair.publicKey);
  const privateRaw = await crypto.subtle.exportKey("pkcs8", keyPair.privateKey);

  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const wrapKey = await deriveWrapKey(passphrase, salt, "encrypt");
  const wrapped = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv: bufferOf(iv) },
    wrapKey,
    privateRaw,
  );

  return {
    public_key: toBase64(new Uint8Array(publicRaw)),
    private_wrapped: toBase64(new Uint8Array(wrapped)),
    wrap_salt: toBase64(salt),
    wrap_iv: toBase64(iv),
  };
}

export async function unlockIdentity(
  stored: StoredChatKey,
  passphrase: string,
): Promise<CryptoKey> {
  const error = validatePassphrase(passphrase);
  if (error) throw new Error(error);

  const wrapKey = await deriveWrapKey(
    passphrase,
    fromBase64(stored.wrap_salt),
    "decrypt",
  );

  let privateRaw: ArrayBuffer;
  try {
    privateRaw = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: bufferOf(fromBase64(stored.wrap_iv)) },
      wrapKey,
      bufferOf(fromBase64(stored.private_wrapped)),
    );
  } catch {
    throw new Error("That passphrase didn't unlock your chat key.");
  }

  return crypto.subtle.importKey(
    "pkcs8",
    privateRaw,
    { name: "ECDH", namedCurve: "P-256" },
    false,
    ["deriveBits"],
  );
}

export async function deriveSharedKey(
  privateKey: CryptoKey,
  publicKeyBase64: string,
): Promise<CryptoKey> {
  const publicKey = await crypto.subtle.importKey(
    "spki",
    bufferOf(fromBase64(publicKeyBase64)),
    { name: "ECDH", namedCurve: "P-256" },
    false,
    [],
  );

  const bits = await crypto.subtle.deriveBits(
    { name: "ECDH", public: publicKey },
    privateKey,
    256,
  );
  const digest = await crypto.subtle.digest("SHA-256", bits);

  return crypto.subtle.importKey(
    "raw",
    digest,
    { name: "AES-GCM" },
    false,
    ["encrypt", "decrypt"],
  );
}

export async function encryptMessage(
  key: CryptoKey,
  text: string,
): Promise<EncryptedPayload> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encrypted = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv: bufferOf(iv) },
    key,
    bufferOf(new TextEncoder().encode(text)),
  );

  return {
    ciphertext: toBase64(new Uint8Array(encrypted)),
    iv: toBase64(iv),
  };
}

export async function decryptMessage(
  key: CryptoKey,
  payload: EncryptedPayload,
): Promise<string> {
  const decrypted = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: bufferOf(fromBase64(payload.iv)) },
    key,
    bufferOf(fromBase64(payload.ciphertext)),
  );

  return new TextDecoder().decode(decrypted);
}

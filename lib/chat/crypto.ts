/**
 * End-to-end encryption helpers for ForgeVyn direct chat.
 *
 * Each user has an ECDH P-256 key pair. The public key lives in a public table
 * so other players can derive a shared AES key. The private key is stored in a
 * separate owner-only table and imported directly on every browser session —
 * no passphrase prompt and no setup screen.
 */

export type StoredChatKey = {
  public_key: string;
  private_key_raw: string;
};

export type EncryptedPayload = {
  ciphertext: string;
  iv: string;
};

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

export async function createIdentity(): Promise<StoredChatKey> {
  const keyPair = await crypto.subtle.generateKey(
    { name: "ECDH", namedCurve: "P-256" },
    true,
    ["deriveBits"],
  );

  const publicRaw = await crypto.subtle.exportKey("spki", keyPair.publicKey);
  const privateRaw = await crypto.subtle.exportKey("pkcs8", keyPair.privateKey);

  return {
    public_key: toBase64(new Uint8Array(publicRaw)),
    private_key_raw: toBase64(new Uint8Array(privateRaw)),
  };
}

export async function importPrivateKey(privateKeyRaw: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    "pkcs8",
    bufferOf(fromBase64(privateKeyRaw)),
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
